import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { AnnotationRecord } from '../../../../shared/contracts'
import { ZERO_CROP_INSETS, measureCanvasCropInsets, type CropInsets } from './margin-crop'
import { buildHighlightPolygons } from './highlight-polygon'
import { TextLayer, type PDFDocumentProxy, type PDFPageProxy, type RenderTask } from './pdf-engine'
import { computeCanvasRenderRatio, pdfRectToViewport, type PageGeometry, type PageRect, type PageTextContent } from './pdf-geometry'
import { extractPageGraphicHints, type PageGraphicHints, type PdfOperatorListLike } from './pdf-graphics'
import { buildPageTextIndex, findTextRangesForMatch, type SearchMatch, type TextSpan } from './pdf-search'
import { attachSelectionHighlight } from './selection-highlight'
import { alignSingleCharacterAdvances } from './text-layer-layout'
import { attachTextSelection } from './text-selection'
import 'pdfjs-dist/web/pdf_viewer.css'
import './page.css'

export interface PdfPageData {
  geometry: PageGeometry
  textContent: PageTextContent
  graphicHints?: PageGraphicHints
  textLayer: TextLayer
  element: HTMLDivElement
  canvas: HTMLCanvasElement
}

export interface PdfPageProps {
  pdf: PDFDocumentProxy
  pageNumber: number
  scale: number
  devicePixelRatio?: number
  scrollRoot: HTMLDivElement | null
  estimatedSize: { width: number; height: number }
  cropMargins?: boolean
  searchMatches?: readonly SearchMatch[]
  activeMatchId?: string | null
  activeSentenceRects?: readonly PageRect[]
  hoveredSentenceRects?: readonly PageRect[]
  annotations?: readonly AnnotationRecord[]
  editingAnnotationId?: string | null
  /** 仅纯译文模式下原文栏宽度被收拢为 0px 时，按页码邻近兜底保持渲染与版面分析触发。 */
  isFallbackActive?: boolean
  onTextStatus(pageNumber: number, hasText: boolean): void
  /** 临时页面资源的借用接口；离开渲染范围/缩放/卸载时以 null 撤销。 */
  onPageData?(pageNumber: number, data: PdfPageData | null): void
  onPageSize?(pageNumber: number, size: { width: number; height: number }): void
  onPageInsets?(pageNumber: number, insets: CropInsets): void
  onActiveMatchRendered?(matchId: string, element: HTMLElement): void
}

type PageStatus = 'idle' | 'loading' | 'ready' | 'error'

interface RenderedHighlightContext {
  surface: HTMLDivElement
  highlightLayer: HTMLDivElement
  geometry: PageGeometry
  spans: TextSpan[]
  textDivs: readonly HTMLElement[]
}

interface HighlightBox {
  left: number
  top: number
  width: number
  height: number
}

interface CommittedPageSurface {
  pdf: PDFDocumentProxy
  pageNumber: number
  surface: HTMLDivElement
  canvas: HTMLCanvasElement
  releaseSelection?: () => void
  releaseHighlight?: () => void
}

function mergeLineBoxes(boxes: HighlightBox[]): HighlightBox[] {
  if (boxes.length <= 1) return boxes
  const merged: HighlightBox[] = []
  for (const box of boxes) {
    const previous = merged[merged.length - 1]
    if (
      previous &&
      Math.abs(previous.top - box.top) <= 2 &&
      Math.abs(previous.height - box.height) <= 2 &&
      box.left <= previous.left + previous.width + 1.5 &&
      previous.left <= box.left + box.width + 1.5
    ) {
      const right = Math.max(previous.left + previous.width, box.left + box.width)
      const bottom = Math.max(previous.top + previous.height, box.top + box.height)
      previous.left = Math.min(previous.left, box.left)
      previous.top = Math.min(previous.top, box.top)
      previous.width = right - previous.left
      previous.height = bottom - previous.top
    } else {
      merged.push({ ...box })
    }
  }
  return merged
}

function buildSentenceHighlightSvg(
  svgNs: string,
  geometry: PageGeometry,
  rects: readonly PageRect[],
  options: { svgClass: string; pathClass: string; radius: number }
): Element | null {
  const viewRects = rects
    .map(pdfRect => pdfRectToViewport(geometry, pdfRect))
    .filter(rect => rect.width > 0 && rect.height > 0)
  const polygons = buildHighlightPolygons(viewRects, { padX: 2, padY: 1, radius: options.radius })
  if (polygons.length === 0) return null
  const svg = document.createElementNS(svgNs, 'svg')
  svg.setAttribute('class', options.svgClass)
  svg.setAttribute('width', String(geometry.viewport.width))
  svg.setAttribute('height', String(geometry.viewport.height))
  svg.setAttribute('viewBox', `0 0 ${geometry.viewport.width} ${geometry.viewport.height}`)
  svg.setAttribute('aria-hidden', 'true')
  for (const poly of polygons) {
    const path = document.createElementNS(svgNs, 'path')
    path.setAttribute('class', options.pathClass)
    path.setAttribute('d', poly.path)
    svg.appendChild(path)
  }
  return svg
}

export function PdfPage({
  pdf,
  pageNumber,
  scale,
  devicePixelRatio,
  scrollRoot,
  estimatedSize,
  cropMargins = false,
  searchMatches,
  activeMatchId = null,
  activeSentenceRects,
  hoveredSentenceRects,
  annotations,
  editingAnnotationId,
  isFallbackActive = false,
  onTextStatus,
  onPageData,
  onPageSize,
  onPageInsets,
  onActiveMatchRendered
}: PdfPageProps): React.JSX.Element {
  const elementRef = useRef<HTMLDivElement>(null)
  const mountRef = useRef<HTMLDivElement>(null)
  const renderQueue = useRef<Promise<void>>(Promise.resolve())
  const callbacks = useRef({ onTextStatus, onPageData, onPageSize, onPageInsets, onActiveMatchRendered })
  const measuredRef = useRef<{ pdf: PDFDocumentProxy; pageNumber: number } | null>(null)
  const renderedRef = useRef<RenderedHighlightContext | null>(null)
  const committedSurfaceRef = useRef<CommittedPageSurface | null>(null)
  const fallbackActiveRef = useRef(isFallbackActive)
  fallbackActiveRef.current = isFallbackActive
  const [nearViewport, setNearViewport] = useState(false)
  const [hasPaintedFrame, setHasPaintedFrame] = useState(false)
  const [size, setSize] = useState(estimatedSize)
  const [insets, setInsets] = useState<CropInsets>(ZERO_CROP_INSETS)
  const [status, setStatus] = useState<PageStatus>('idle')
  const [renderVersion, setRenderVersion] = useState(0)

  const disposeCommittedSurface = useCallback((notifyClear: boolean): void => {
    const committed = committedSurfaceRef.current
    if (!committed) return
    committedSurfaceRef.current = null
    renderedRef.current = null
    committed.releaseHighlight?.()
    committed.releaseSelection?.()
    committed.surface.remove()
    committed.canvas.width = 0
    committed.canvas.height = 0
    if (notifyClear) {
      callbacks.current.onPageData?.(committed.pageNumber, null)
    }
  }, [])

  useLayoutEffect(() => {
    callbacks.current = { onTextStatus, onPageData, onPageSize, onPageInsets, onActiveMatchRendered }
  }, [onTextStatus, onPageData, onPageSize, onPageInsets, onActiveMatchRendered])

  useEffect(() => {
    measuredRef.current = null
    setInsets(ZERO_CROP_INSETS)
  }, [pdf, pageNumber])

  useEffect(() => {
    const element = elementRef.current
    if (!element || !scrollRoot) return
    if (scrollRoot.clientWidth <= 2 || scrollRoot.clientHeight <= 2) {
      setNearViewport(isFallbackActive)
    }
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      if (!entry.isIntersecting && (scrollRoot.clientWidth <= 2 || scrollRoot.clientHeight <= 2)) {
        if (fallbackActiveRef.current) {
          setNearViewport(true)
        }
        return
      }
      setNearViewport(entry.isIntersecting)
    }, { root: scrollRoot, rootMargin: '800px 0px' })
    observer.observe(element)

    let wasCollapsed = scrollRoot.clientWidth <= 2 || scrollRoot.clientHeight <= 2
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            const collapsed = scrollRoot.clientWidth <= 2 || scrollRoot.clientHeight <= 2
            if (collapsed) {
              if (fallbackActiveRef.current) {
                setNearViewport(true)
              }
            } else if (wasCollapsed) {
              const rootRect = scrollRoot.getBoundingClientRect()
              const elRect = element.getBoundingClientRect()
              if (elRect.bottom >= rootRect.top - 800 && elRect.top <= rootRect.bottom + 800) {
                setNearViewport(true)
              }
            }
            wasCollapsed = collapsed
          })
        : null
    resizeObserver?.observe(scrollRoot)

    return () => {
      observer.disconnect()
      resizeObserver?.disconnect()
    }
  }, [scrollRoot, isFallbackActive])

  useEffect(() => {
    const committed = committedSurfaceRef.current
    if (committed && (!nearViewport || committed.pdf !== pdf || committed.pageNumber !== pageNumber)) {
      disposeCommittedSurface(true)
      setHasPaintedFrame(false)
    }
  }, [pdf, pageNumber, nearViewport, disposeCommittedSurface])

  useEffect(() => {
    return () => {
      disposeCommittedSurface(true)
    }
  }, [disposeCommittedSurface])

  useLayoutEffect(() => {
    const committed = committedSurfaceRef.current
    if (committed && nearViewport && committed.pdf === pdf && committed.pageNumber === pageNumber) {
      committed.surface.classList.add('pdf-page-surface--stale')
    }
  }, [pdf, pageNumber, scale, devicePixelRatio, nearViewport])

  useEffect(() => {
    const mount = mountRef.current
    const element = elementRef.current
    if (!nearViewport || !mount || !element) {
      setStatus('idle')
      return
    }
    let cancelled = false
    let renderTask: RenderTask | undefined
    let textLayer: TextLayer | undefined
    let surface: HTMLDivElement | undefined
    let canvas: HTMLCanvasElement | undefined
    let page: PDFPageProxy | undefined
    let committedThisRun = false
    let releaseSelection: (() => void) | undefined
    let releaseHighlight: (() => void) | undefined
    const tasks: Promise<unknown>[] = []
    setStatus('loading')

    // 同页新任务等待旧任务彻底结束；使用隐形离屏 staging 表面就绪后再原子切换，缩放期间旧帧无缝拉伸保持可见。
    const work = renderQueue.current.then(async () => {
      try {
        if (cancelled) return
        page = await pdf.getPage(pageNumber)
        if (cancelled) return
        const viewport = page.getViewport({ scale })
        if (viewport.width <= 0 || viewport.height <= 0 || !Number.isFinite(viewport.width * viewport.height)) throw new Error('无效页面尺寸')
        const natural = page.getViewport({ scale: 1 })
        setSize(previous => previous.width === natural.width && previous.height === natural.height ? previous : { width: natural.width, height: natural.height })
        callbacks.current.onPageSize?.(pageNumber, { width: natural.width, height: natural.height })
        surface = document.createElement('div')
        surface.className = 'pdf-page-surface pdf-page-surface--staging'
        surface.style.width = viewport.width + 'px'
        surface.style.height = viewport.height + 'px'
        surface.style.setProperty('--total-scale-factor', String(viewport.scale * viewport.userUnit))
        // 保留 PDF.js 6 的舍入变量，同时使 CSS 尺寸与统一 viewport 仅有亚像素误差。
        surface.style.setProperty('--scale-round-x', '0.000001px')
        surface.style.setProperty('--scale-round-y', '0.000001px')
        canvas = document.createElement('canvas')
        canvas.setAttribute('aria-hidden', 'true')
        canvas.style.width = viewport.width + 'px'
        canvas.style.height = viewport.height + 'px'
        const dpr = devicePixelRatio ?? (window.devicePixelRatio || 1)
        const ratio = computeCanvasRenderRatio(viewport.width, viewport.height, scale, dpr)
        canvas.width = Math.max(1, Math.round(viewport.width * ratio))
        canvas.height = Math.max(1, Math.round(viewport.height * ratio))
        const outputScale = { x: canvas.width / viewport.width, y: canvas.height / viewport.height }
        const textElement = document.createElement('div')
        textElement.className = 'textLayer'
        const highlightLayer = document.createElement('div')
        highlightLayer.className = 'pdf-highlight-layer'
        highlightLayer.setAttribute('aria-hidden', 'true')
        surface.append(canvas, textElement, highlightLayer)
        // 保留旧 committed 表面不移除，以 opacity: 0 的 staging 表面挂载供 TextLayer 与单字宽测量读取布局。
        mount.appendChild(surface)
        renderTask = page.render({ canvas, viewport, transform: [outputScale.x, 0, 0, outputScale.y, 0, 0] })
        tasks.push(renderTask.promise)
        // 尽早捕获拒绝，避免文字提取期间 Canvas 错误成为未处理 rejection。
        void renderTask.promise.catch(() => {})
        const textContent = await page.getTextContent({ includeMarkedContent: true })
        // Canvas 渲染负责加载 PDF 字体；等待字体就绪后再测量 TextLayer，避免使用回退字体。
        await renderTask.promise
        if (cancelled) return
        textLayer = new TextLayer({ textContentSource: textContent, container: textElement, viewport })
        tasks.push(textLayer.render())
        await Promise.all(tasks)
        if (cancelled) return
        alignSingleCharacterAdvances(textContent, textLayer.textDivs, viewport)
        if (measuredRef.current?.pdf !== pdf || measuredRef.current?.pageNumber !== pageNumber) {
          try {
            const context = canvas.getContext('2d')
            if (context) {
              const image = context.getImageData(0, 0, canvas.width, canvas.height)
              const marginPx = Math.max(4, Math.round(8 * Math.min(outputScale.x, outputScale.y)))
              const measured = measureCanvasCropInsets(image.data, canvas.width, canvas.height, marginPx)
              measuredRef.current = { pdf, pageNumber }
              setInsets(measured)
              callbacks.current.onPageInsets?.(pageNumber, measured)
            }
          } catch {
            // 测量白边失败时回退为不裁剪，不阻断页面显示。
          }
        }
        const geometry = { pageNumber, viewport, outputScale }
        const operatorList = await page.getOperatorList().catch(() => null)
        if (cancelled) return
        const graphicHints = operatorList
          ? extractPageGraphicHints(operatorList as unknown as PdfOperatorListLike, geometry)
          : undefined
        if (scrollRoot) {
          releaseSelection = attachTextSelection(textElement, textLayer.textDivs, scrollRoot)
          releaseHighlight = attachSelectionHighlight(surface, canvas, textElement, scrollRoot, geometry, textContent, textLayer.textDivs)
        }
        if (cancelled) return

        // 全部像素、文字层与选区挂载就绪后再同帧显影并淘汰旧表面，杜绝任何空白闪屏。
        surface.classList.remove('pdf-page-surface--staging')
        disposeCommittedSurface(false)
        committedSurfaceRef.current = {
          pdf,
          pageNumber,
          surface,
          canvas,
          releaseSelection,
          releaseHighlight
        }
        renderedRef.current = {
          surface,
          highlightLayer,
          geometry,
          spans: buildPageTextIndex(textContent).spans,
          textDivs: textLayer.textDivs
        }
        committedThisRun = true
        callbacks.current.onTextStatus(pageNumber, textContent.items.some(item => 'str' in item && item.str.trim().length > 0))
        callbacks.current.onPageData?.(pageNumber, { geometry, textContent, graphicHints, textLayer, element, canvas })
        setHasPaintedFrame(true)
        setRenderVersion(version => version + 1)
        setStatus('ready')
      } catch (error: unknown) {
        if (!cancelled) {
          disposeCommittedSurface(true)
          setHasPaintedFrame(false)
          renderTask?.cancel()
          textLayer?.cancel()
          setStatus('error')
          // 页面级错误通过状态呈现，不将 PDF 正文或内部路径输出到日志。
          void error
        }
      } finally {
        await Promise.allSettled(tasks)
        if (!committedThisRun) {
          releaseHighlight?.()
          releaseSelection?.()
          surface?.remove()
          if (canvas) { canvas.width = 0; canvas.height = 0 }
        }
        if (page && !page.destroyed) page.cleanup()
      }
    })
    // 队列始终保持 fulfilled，文献销毁等异常不会阻断下一轮渲染。
    renderQueue.current = work.catch(() => {})
    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
      if (!committedThisRun) {
        releaseHighlight?.()
        releaseSelection?.()
        surface?.remove()
        void work.finally(() => { if (!committedThisRun && canvas) { canvas.width = 0; canvas.height = 0 } }).catch(() => {})
      }
    }
  }, [pdf, pageNumber, scale, devicePixelRatio, nearViewport, scrollRoot, disposeCommittedSurface])

  useLayoutEffect(() => {
    const rendered = renderedRef.current
    if (status !== 'ready' || !rendered) return
    const { surface, highlightLayer, geometry, spans, textDivs } = rendered
    const hasSearch = Boolean(searchMatches && searchMatches.length > 0)
    const hasSentence = Boolean(activeSentenceRects && activeSentenceRects.length > 0)
    const hasHoveredSentence = Boolean(hoveredSentenceRects && hoveredSentenceRects.length > 0)
    const hasAnnotations = Boolean(annotations && annotations.length > 0)
    if (!hasSearch && !hasSentence && !hasHoveredSentence && !hasAnnotations) {
      highlightLayer.replaceChildren()
      return
    }

    const svgNs = 'http://www.w3.org/2000/svg'
    const nodes: Element[] = []
    if (annotations && annotations.length > 0) {
      const annSvg = document.createElementNS(svgNs, 'svg')
      annSvg.setAttribute('class', 'pdf-annotation-highlight-svg')
      annSvg.setAttribute('width', String(geometry.viewport.width))
      annSvg.setAttribute('height', String(geometry.viewport.height))
      annSvg.setAttribute('viewBox', `0 0 ${geometry.viewport.width} ${geometry.viewport.height}`)
      annSvg.setAttribute('aria-hidden', 'true')
      for (const ann of annotations) {
        const viewRects = ann.rects
          .map(pdfRect => pdfRectToViewport(geometry, pdfRect))
          .filter(rect => rect.width > 0 && rect.height > 0)
        const polygons = buildHighlightPolygons(viewRects, { padX: 1.5, padY: 0.8, radius: 3 })
        for (const poly of polygons) {
          const path = document.createElementNS(svgNs, 'path')
          const editingClass = editingAnnotationId === ann.id ? ' is-editing' : ''
          path.setAttribute('class', `pdf-annotation-highlight pdf-annotation-highlight--${ann.color}${editingClass}`)
          path.setAttribute('data-annotation-id', ann.id)
          path.setAttribute('d', poly.path)
          annSvg.appendChild(path)
        }
      }
      if (annSvg.childNodes.length > 0) nodes.push(annSvg)
    }
    if (hoveredSentenceRects && hoveredSentenceRects.length > 0) {
      const hoverSvg = buildSentenceHighlightSvg(svgNs, geometry, hoveredSentenceRects, {
        svgClass: 'pdf-sentence-hover-svg',
        pathClass: 'pdf-sentence-hover',
        radius: 3
      })
      if (hoverSvg) nodes.push(hoverSvg)
    }
    if (activeSentenceRects && activeSentenceRects.length > 0) {
      const activeSvg = buildSentenceHighlightSvg(svgNs, geometry, activeSentenceRects, {
        svgClass: 'pdf-sentence-highlight-svg',
        pathClass: 'pdf-sentence-highlight',
        radius: 3.5
      })
      if (activeSvg) nodes.push(activeSvg)
    }

    const bounds = surface.getBoundingClientRect()
    let activeElement: HTMLElement | null = null
    if (searchMatches && searchMatches.length > 0 && bounds.width > 0 && bounds.height > 0) {
      const range = document.createRange()

      for (const match of searchMatches) {
        const segments = findTextRangesForMatch(spans, match.startOffset, match.endOffset)
        const boxes: HighlightBox[] = []
        for (const segment of segments) {
          const div = textDivs[segment.divIndex]
          const textNode = div?.firstChild
          if (!(textNode instanceof Text) || !div.isConnected) continue
          const start = Math.max(0, Math.min(textNode.length, segment.localStart))
          const end = Math.max(start, Math.min(textNode.length, segment.localEnd))
          if (end <= start) continue
          range.setStart(textNode, start)
          range.setEnd(textNode, end)
          for (const rect of range.getClientRects()) {
            if (rect.width <= 0 || rect.height <= 0) continue
            boxes.push({
              left: rect.left - bounds.left,
              top: rect.top - bounds.top,
              width: rect.width,
              height: rect.height
            })
          }
        }
        const isActive = activeMatchId !== null && match.id === activeMatchId
        for (const box of mergeLineBoxes(boxes)) {
          const marker = document.createElement('div')
          marker.className = isActive ? 'pdf-search-match pdf-search-match--active' : 'pdf-search-match'
          marker.dataset.matchId = match.id
          marker.style.left = `${box.left}px`
          marker.style.top = `${box.top}px`
          marker.style.width = `${box.width}px`
          marker.style.height = `${box.height}px`
          nodes.push(marker)
          if (isActive && !activeElement) activeElement = marker
        }
      }
    }

    highlightLayer.replaceChildren(...nodes)
    if (activeElement && activeMatchId) {
      callbacks.current.onActiveMatchRendered?.(activeMatchId, activeElement)
    }
  }, [status, renderVersion, searchMatches, activeMatchId, activeSentenceRects, hoveredSentenceRects, annotations, editingAnnotationId])

  const activeInsets = cropMargins ? insets : ZERO_CROP_INSETS
  const fullWidth = size.width * scale
  const fullHeight = size.height * scale
  const style: CSSProperties = {
    width: fullWidth * (1 - activeInsets.left - activeInsets.right),
    height: fullHeight * (1 - activeInsets.top - activeInsets.bottom)
  }
  const mountStyle: CSSProperties = {
    left: -(fullWidth * activeInsets.left),
    top: -(fullHeight * activeInsets.top),
    width: fullWidth,
    height: fullHeight
  }

  return <div ref={elementRef} className="pdf-page" style={style} data-page-number={pageNumber} data-rendered={status === 'ready'} role="region" aria-label={'PDF 第 ' + pageNumber + ' 页'}>
    <div ref={mountRef} className="pdf-page-mount" style={mountStyle} />
    {(status === 'error' || (status !== 'ready' && !hasPaintedFrame)) && <div className={'pdf-page-status' + (status === 'error' ? ' pdf-page-error' : '')} role={status === 'error' ? 'alert' : undefined}>
      {status === 'error' ? '第 ' + pageNumber + ' 页无法渲染，文件可能已损坏。请重新导入或选择其他文献。' : status === 'loading' ? '正在渲染第 ' + pageNumber + ' 页…' : '第 ' + pageNumber + ' 页'}
    </div>}
  </div>
}
