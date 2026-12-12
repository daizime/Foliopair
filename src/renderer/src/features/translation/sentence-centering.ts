import { flushSync } from 'react-dom'
import type { AnalyzedBlock, AnalyzedSentence, PageLayoutResult } from '../reader/layout-analysis'
import type { PageRect } from '../reader/pdf-geometry'
import type { SplitPaneViewMode } from '../reader/split-panes'

export type CenteringMode = 'always' | 'if-outside-middle-band'

export interface ViewportBox {
  top: number
  bottom: number
  left: number
  right: number
  width: number
  height: number
}

export interface ScrollContainerBox {
  top: number
  left: number
  clientWidth: number
  clientHeight: number
  scrollTop: number
  scrollLeft: number
  scrollWidth: number
  scrollHeight: number
}

export interface CenteringDecision {
  shouldScroll: boolean
  top: number
  left: number
}

export interface CenterableSentenceLink {
  pageNumber: number
  sentenceIds: readonly string[]
  sourceRects: readonly PageRect[]
  sentenceRects?: readonly PageRect[]
  origin: 'left' | 'right'
  suppressLeftOverlay: boolean
  suppressRightOverlay?: boolean
  interaction?: 'click' | 'selection' | 'programmatic'
}

export interface CenterActiveSentenceOptions {
  activeLink: CenterableSentenceLink
  viewMode: SplitPaneViewMode
  scrollSyncLocked: boolean
  pdfScrollEl: HTMLElement | null
  translationScrollEl: HTMLElement | null
  layouts?: ReadonlyMap<number, PageLayoutResult>
  preferLayoutMount?: boolean
  onBeforeLeftScroll?: () => void
  onSuppressDualSync?: (durationMs?: number) => void
}

export interface ColumnFocusGeometry {
  columnIndex: number
  isMultiColumn: boolean
  columnLeft: number
  columnRight: number
  columnWidth: number
  bodyFontSize: number
  sentenceDisplayBox: PageRect
}

export interface ScheduleFocusAndCenterOptions extends CenterActiveSentenceOptions {
  getScale?: () => number
  setScale?: (scale: number, options?: { skipAnchor?: boolean }) => void
}

export interface FlipZoomFrameInput {
  invScale: number
  startVx: number
  startVy: number
  endVx: number
  endVy: number
  baseOffsetX: number
  baseOffsetY: number
  localX: number
  localY: number
  progress: number
}

export interface FlipZoomFrameResult {
  scale: number
  tx: number
  ty: number
}

export interface FocusCenterLifecycle {
  onDone?: () => void
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  if (max <= min) return min
  return Math.max(min, Math.min(max, value))
}

/** 通用减速缓动曲线：前半段积极响应，后半段自然轻柔落定。 */
export function easeOutQuart(t: number): number {
  const c = clamp(t, 0, 1)
  return 1 - Math.pow(1 - c, 4)
}

/** 根据视口平移距离自适应平滑居中时长，兼顾短距利落与长距顺滑。 */
export function computeSmoothScrollDurationMs(distancePx: number): number {
  if (!Number.isFinite(distancePx) || distancePx <= 0) return 240
  return Math.round(clamp(220 + distancePx * 0.16, 240, 380))
}

/**
 * 计算焦距缩放 FLIP 动画任意时刻的 CSS 变换：
 * - 倍率以几何插值从 `invScale` 均匀缩放至 `1.0`；
 * - 锚点从旧视口坐标 `(startVx, startVy)` 线性平滑滑向终态中心 `(endVx, endVy)`。
 */
export function computeFlipZoomFrame(input: FlipZoomFrameInput): FlipZoomFrameResult {
  const { invScale, startVx, startVy, endVx, endVy, baseOffsetX, baseOffsetY, localX, localY, progress } = input
  const e = easeOutQuart(progress)
  const safeInvScale = invScale > 0 && Number.isFinite(invScale) ? invScale : 1
  const scale = Math.pow(safeInvScale, 1 - e)
  const curVx = startVx + (endVx - startVx) * e
  const curVy = startVy + (endVy - startVy) * e
  const tx = curVx - baseOffsetX - localX * scale
  const ty = curVy - baseOffsetY - localY * scale
  return { scale, tx, ty }
}

/**
 * 计算将目标框居中到滚动容器视口中心所需的目标滚动偏移；
 * 在 `'if-outside-middle-band'` 模式下，若目标已位于画面中间舒适带则不产生无谓跳动。
 */
export function computeCenteringScrollTarget(
  container: ScrollContainerBox,
  target: ViewportBox,
  mode: CenteringMode
): CenteringDecision {
  if (
    !Number.isFinite(target.top) ||
    !Number.isFinite(target.bottom) ||
    !Number.isFinite(target.left) ||
    !Number.isFinite(target.right) ||
    container.clientHeight <= 0 ||
    container.clientWidth <= 0
  ) {
    return { shouldScroll: false, top: container.scrollTop, left: container.scrollLeft }
  }

  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
  const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth)

  const targetMidY = (target.top + target.bottom) / 2
  const containerMidY = container.top + container.clientHeight / 2
  const desiredTop = clamp(container.scrollTop + (targetMidY - containerMidY), 0, maxTop)

  const targetMidX = (target.left + target.right) / 2
  const containerMidX = container.left + container.clientWidth / 2
  const desiredLeft =
    maxLeft > 2 ? clamp(container.scrollLeft + (targetMidX - containerMidX), 0, maxLeft) : container.scrollLeft

  if (mode === 'if-outside-middle-band') {
    const bandTop = container.top + container.clientHeight * 0.28
    const bandBottom = container.top + container.clientHeight * 0.72
    const insideY =
      targetMidY >= bandTop &&
      targetMidY <= bandBottom &&
      target.top >= container.top + 16 &&
      target.bottom <= container.top + container.clientHeight - 16

    const bandLeft = container.left + container.clientWidth * 0.25
    const bandRight = container.left + container.clientWidth * 0.75
    const insideX =
      maxLeft <= 2 ||
      (targetMidX >= bandLeft &&
        targetMidX <= bandRight &&
        target.left >= container.left + 12 &&
        target.right <= container.left + container.clientWidth - 12)

    if (insideY && insideX) {
      return { shouldScroll: false, top: container.scrollTop, left: container.scrollLeft }
    }
  }

  const needsY = Math.abs(desiredTop - container.scrollTop) > 4
  const needsX = maxLeft > 2 && Math.abs(desiredLeft - container.scrollLeft) > 8
  if (!needsY && !needsX) {
    return { shouldScroll: false, top: container.scrollTop, left: container.scrollLeft }
  }

  return {
    shouldScroll: true,
    top: needsY ? desiredTop : container.scrollTop,
    left: needsX ? desiredLeft : container.scrollLeft
  }
}

/**
 * 依据当前视图模式、双栏锁定状态以及触发来源，决定需要自动居中的面板集合。
 */
export function resolvePanesToCenter({
  viewMode,
  scrollSyncLocked,
  origin
}: {
  viewMode: SplitPaneViewMode
  scrollSyncLocked: boolean
  origin: 'left' | 'right'
}): { centerLeft: boolean; centerRight: boolean } {
  if (viewMode === 'source') {
    return { centerLeft: true, centerRight: false }
  }
  if (viewMode === 'translation') {
    return { centerLeft: false, centerRight: true }
  }
  if (scrollSyncLocked) {
    return { centerLeft: true, centerRight: true }
  }
  return {
    centerLeft: origin === 'left',
    centerRight: origin === 'right'
  }
}

function measureUnionViewportBox(
  rects: Iterable<{ left: number; top: number; right: number; bottom: number; width: number; height: number }>
): ViewportBox | null {
  let minLeft = Number.POSITIVE_INFINITY
  let minTop = Number.POSITIVE_INFINITY
  let maxRight = Number.NEGATIVE_INFINITY
  let maxBottom = Number.NEGATIVE_INFINITY
  let count = 0

  for (const r of rects) {
    if (
      !Number.isFinite(r.left) ||
      !Number.isFinite(r.top) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height) ||
      r.width <= 0 ||
      r.height <= 0
    ) {
      continue
    }
    minLeft = Math.min(minLeft, r.left)
    minTop = Math.min(minTop, r.top)
    maxRight = Math.max(maxRight, r.right)
    maxBottom = Math.max(maxBottom, r.bottom)
    count += 1
  }

  if (count === 0) return null
  return {
    left: minLeft,
    top: minTop,
    right: maxRight,
    bottom: maxBottom,
    width: maxRight - minLeft,
    height: maxBottom - minTop
  }
}

function readScrollContainerBox(el: HTMLElement): ScrollContainerBox {
  const rect = el.getBoundingClientRect()
  return {
    top: rect.top + el.clientTop,
    left: rect.left + el.clientLeft,
    clientWidth: el.clientWidth,
    clientHeight: el.clientHeight,
    scrollTop: el.scrollTop,
    scrollLeft: el.scrollLeft,
    scrollWidth: el.scrollWidth,
    scrollHeight: el.scrollHeight
  }
}

function measureSelectionBoxInsideContainer(container: HTMLElement): ViewportBox | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const anchorIn = sel.anchorNode ? container.contains(sel.anchorNode) : false
  const focusIn = sel.focusNode ? container.contains(sel.focusNode) : false
  if (!anchorIn && !focusIn) return null
  const range = sel.getRangeAt(0)
  return measureUnionViewportBox(Array.from(range.getClientRects()))
}

function mergeDisplayRects(rects: readonly PageRect[]): PageRect | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const r of rects) {
    if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || r.width <= 0 || r.height <= 0) continue
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.width)
    maxY = Math.max(maxY, r.y + r.height)
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
}

function rectOverlapArea(a: PageRect, b: PageRect): number {
  const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  const oy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
  return ox * oy
}

function findMatchedSentencesForLink(
  layout: PageLayoutResult,
  activeLink: CenterableSentenceLink
): AnalyzedSentence[] {
  if (activeLink.sentenceIds.length > 0) {
    const idSet = new Set(activeLink.sentenceIds)
    const byId = layout.sentences.filter(sentence => idSet.has(sentence.id))
    if (byId.length > 0) return byId
  }
  const sourceRects =
    activeLink.sentenceRects && activeLink.sentenceRects.length > 0
      ? activeLink.sentenceRects
      : activeLink.sourceRects
  if (sourceRects.length === 0) return []
  let bestSentence: AnalyzedSentence | null = null
  let bestArea = 0
  for (const sentence of layout.sentences) {
    const candidateRects = sentence.rects.length > 0 ? sentence.rects : [sentence.bounds]
    let area = 0
    for (const cr of candidateRects) {
      for (const sr of sourceRects) {
        area += rectOverlapArea(cr, sr)
      }
    }
    if (area > bestArea) {
      bestArea = area
      bestSentence = sentence
    }
  }
  return bestSentence ? [bestSentence] : []
}

function pickRepresentativeBlocksForColumn(
  layout: PageLayoutResult,
  colIdx: number,
  matchedSentence: AnalyzedSentence
): AnalyzedBlock[] {
  const sameColBlocks = layout.blocks.filter(block => block.columnIndex === colIdx)
  const nonVisual = sameColBlocks.filter(block => block.kind !== 'figure' && block.kind !== 'table')
  const bodyLike = nonVisual.filter(block => block.kind === 'paragraph' || block.kind === 'list-item')

  if (colIdx === 0) {
    const minWide = layout.naturalWidth * 0.22
    const wideBody = bodyLike.filter(block => block.displayBounds.width >= minWide)
    if (wideBody.length > 0) return wideBody
    if (bodyLike.length > 0) return bodyLike
    const wideNonVisual = nonVisual.filter(block => block.displayBounds.width >= minWide)
    if (wideNonVisual.length > 0) return wideNonVisual
  } else {
    if (bodyLike.length > 0) return bodyLike
  }
  if (nonVisual.length > 0) return nonVisual
  if (sameColBlocks.length > 0) return sameColBlocks
  const matchedBlock = layout.blocks.find(block => block.id === matchedSentence.blockId)
  return matchedBlock ? [matchedBlock] : []
}

/**
 * 解析目标句段所在的阅读栏（左栏 / 右栏 / 单栏全宽）水平坐标范围，供自动适度放大与整栏水平居中对齐。
 */
export function resolveColumnFocusGeometry(
  layout: PageLayoutResult | undefined,
  activeLink: CenterableSentenceLink
): ColumnFocusGeometry | null {
  if (!layout || layout.naturalWidth <= 0 || layout.naturalHeight <= 0) return null
  const matched = findMatchedSentencesForLink(layout, activeLink)
  if (matched.length === 0) return null

  const primary = matched[0]
  let colIdx = primary.columnIndex
  let sentenceDisplayBox: PageRect | null = null

  if (matched.length === 1 && primary.crossColumn && primary.fragments.length > 0) {
    const primaryFragment =
      primary.fragments.find(fragment => fragment.columnIndex === primary.columnIndex) ?? primary.fragments[0]
    colIdx = primaryFragment.columnIndex
    sentenceDisplayBox = primaryFragment.displayRect
  } else {
    const rawRects: PageRect[] = []
    for (const s of matched) {
      if (s.displayRects.length > 0) rawRects.push(...s.displayRects)
      else rawRects.push(s.displayBounds)
    }
    sentenceDisplayBox = mergeDisplayRects(rawRects)
  }

  if (!sentenceDisplayBox) return null

  const isMultiColumn = layout.columnCount >= 2 && colIdx > 0
  const repBlocks = pickRepresentativeBlocksForColumn(layout, colIdx, primary)
  const colBounds = mergeDisplayRects(repBlocks.map(block => block.displayBounds))

  let columnLeft = colBounds ? Math.min(colBounds.x, sentenceDisplayBox.x) : sentenceDisplayBox.x
  let columnRight = colBounds
    ? Math.max(colBounds.x + colBounds.width, sentenceDisplayBox.x + sentenceDisplayBox.width)
    : sentenceDisplayBox.x + sentenceDisplayBox.width

  columnLeft = clamp(columnLeft, 0, layout.naturalWidth)
  columnRight = clamp(columnRight, Math.min(layout.naturalWidth, columnLeft + 1), layout.naturalWidth)

  return {
    columnIndex: colIdx,
    isMultiColumn,
    columnLeft,
    columnRight,
    columnWidth: Math.max(60, columnRight - columnLeft),
    bodyFontSize: layout.bodyFontSize > 0 ? layout.bodyFontSize : 10,
    sentenceDisplayBox
  }
}

/**
 * 计算点击句段/引文居中时兼顾“聚焦当前阅读栏”与“字号阅读舒适度上限”的目标缩放倍率；
 * 若无需放大（包括拖选文本或已达到目标倍率），返回 `null`。
 */
export function computeColumnFocusScale(options: {
  layout: PageLayoutResult | undefined
  activeLink: CenterableSentenceLink
  currentScale: number
  paneClientWidth: number
  viewMode: SplitPaneViewMode
}): number | null {
  const { layout, activeLink, currentScale, paneClientWidth } = options
  if (activeLink.interaction === 'selection') return null
  if (!layout || paneClientWidth <= 120 || !Number.isFinite(currentScale) || currentScale <= 0) return null

  const geom = resolveColumnFocusGeometry(layout, activeLink)
  if (!geom) return null

  const targetFillRatio = geom.isMultiColumn ? 0.88 : 0.9
  const fitColumnScale = (paneClientWidth * targetFillRatio) / geom.columnWidth

  const effectiveFontPt = clamp(geom.bodyFontSize, 7.5, 16)
  const maxComfortFontPx = geom.isMultiColumn ? 19.5 : 18.5
  const comfortFontCapScale = maxComfortFontPx / effectiveFontPt
  const hardMaxScale = geom.isMultiColumn ? 2.1 : 1.85

  const rawTarget = Math.min(fitColumnScale, comfortFontCapScale, hardMaxScale)
  const nextScale = clamp(Math.round(rawTarget * 100) / 100, 0.5, 3)

  if (nextScale <= currentScale + 0.05) return null
  return nextScale
}

function projectColumnHorizontalOntoSurface(
  surface: HTMLElement | null,
  layout: PageLayoutResult | undefined,
  geom: ColumnFocusGeometry | null
): { left: number; right: number; width: number } | null {
  if (!surface || !layout || !geom || layout.naturalWidth <= 0) return null
  const surfaceBox = surface.getBoundingClientRect()
  if (surfaceBox.width <= 0) return null
  const sx = surfaceBox.width / layout.naturalWidth
  const left = surfaceBox.left + geom.columnLeft * sx
  const right = surfaceBox.left + geom.columnRight * sx
  return { left, right, width: Math.max(1, right - left) }
}

function mergeHorizontalColumnIntoBox(
  box: ViewportBox | null,
  surface: HTMLElement | null,
  layout: PageLayoutResult | undefined,
  link: CenterableSentenceLink
): ViewportBox | null {
  if (!box) return null
  if (link.interaction === 'selection') return box
  const geom = resolveColumnFocusGeometry(layout, link)
  const colSpan = projectColumnHorizontalOntoSurface(surface, layout, geom)
  if (!colSpan) return box
  return {
    top: box.top,
    bottom: box.bottom,
    height: box.height,
    left: colSpan.left,
    right: colSpan.right,
    width: colSpan.width
  }
}

function measureLayoutRectsAsViewportBox(
  pageSurface: HTMLElement | null,
  layout: PageLayoutResult | undefined,
  link: CenterableSentenceLink
): ViewportBox | null {
  if (!pageSurface || !layout || layout.naturalWidth <= 0 || layout.naturalHeight <= 0) return null
  const surfaceBox = pageSurface.getBoundingClientRect()
  if (surfaceBox.width <= 0 || surfaceBox.height <= 0) return null
  const sx = surfaceBox.width / layout.naturalWidth
  const sy = surfaceBox.height / layout.naturalHeight

  if (link.interaction !== 'selection') {
    const geom = resolveColumnFocusGeometry(layout, link)
    if (geom) {
      const r = geom.sentenceDisplayBox
      const top = surfaceBox.top + r.y * sy
      const height = r.height * sy
      const left = surfaceBox.left + geom.columnLeft * sx
      const right = surfaceBox.left + geom.columnRight * sx
      return {
        left,
        top,
        right,
        bottom: top + height,
        width: Math.max(1, right - left),
        height
      }
    }
  }

  if (link.sentenceIds.length > 0) {
    const idSet = new Set(link.sentenceIds)
    const displayRects: ViewportBox[] = []
    for (const sentence of layout.sentences) {
      if (!idSet.has(sentence.id)) continue
      const rects = sentence.displayRects.length > 0 ? sentence.displayRects : [sentence.displayBounds]
      for (const r of rects) {
        if (r.width <= 0 || r.height <= 0) continue
        const left = surfaceBox.left + r.x * sx
        const top = surfaceBox.top + r.y * sy
        const width = r.width * sx
        const height = r.height * sy
        displayRects.push({ left, top, right: left + width, bottom: top + height, width, height })
      }
    }
    const union = measureUnionViewportBox(displayRects)
    if (union) return union
  }

  // 无 displayRects 时按常规未旋转 PDF 坐标系垂直翻转估算兜底
  const rawRects = link.sentenceRects && link.sentenceRects.length > 0 ? link.sentenceRects : link.sourceRects
  const approxRects: ViewportBox[] = []
  for (const r of rawRects) {
    if (r.width <= 0 || r.height <= 0) continue
    const left = surfaceBox.left + r.x * sx
    const top = surfaceBox.top + (layout.naturalHeight - (r.y + r.height)) * sy
    const width = r.width * sx
    const height = r.height * sy
    approxRects.push({ left, top, right: left + width, bottom: top + height, width, height })
  }
  return measureUnionViewportBox(approxRects)
}

function measureLeftTargetBox(
  pdfScrollEl: HTMLElement,
  link: CenterableSentenceLink,
  layouts?: ReadonlyMap<number, PageLayoutResult>,
  preferLayoutMount = false
): ViewportBox | null {
  const layout = layouts?.get(link.pageNumber)
  const mount =
    pdfScrollEl.querySelector<HTMLElement>(`.pdf-page[data-page-number="${link.pageNumber}"] .pdf-page-mount`) ??
    pdfScrollEl.querySelector<HTMLElement>(`.pdf-page[data-page-number="${link.pageNumber}"] .pdf-page-surface`) ??
    pdfScrollEl.querySelector<HTMLElement>(`.pdf-page[data-page-number="${link.pageNumber}"]`)

  if (preferLayoutMount) {
    const fromMount = measureLayoutRectsAsViewportBox(mount, layout, link)
    if (fromMount) return fromMount
  }

  if (!link.suppressLeftOverlay) {
    const highlights = pdfScrollEl.querySelectorAll<HTMLElement>(
      `.pdf-page[data-page-number="${link.pageNumber}"] .pdf-sentence-highlight`
    )
    const fromHighlight = measureUnionViewportBox(Array.from(highlights, el => el.getBoundingClientRect()))
    if (fromHighlight) return mergeHorizontalColumnIntoBox(fromHighlight, mount, layout, link)
  }

  const fromSelection = measureSelectionBoxInsideContainer(pdfScrollEl)
  if (fromSelection) return fromSelection

  return measureLayoutRectsAsViewportBox(mount, layout, link)
}

function measureRightTargetBox(
  translationScrollEl: HTMLElement,
  link: CenterableSentenceLink,
  layouts?: ReadonlyMap<number, PageLayoutResult>,
  preferLayoutMount = false
): ViewportBox | null {
  const layout = layouts?.get(link.pageNumber)
  const mount =
    translationScrollEl.querySelector<HTMLElement>(
      `.translation-page[data-page-number="${link.pageNumber}"] .translation-page-mount`
    ) ??
    translationScrollEl.querySelector<HTMLElement>(`.translation-page[data-page-number="${link.pageNumber}"]`)

  if (preferLayoutMount) {
    const fromMount = measureLayoutRectsAsViewportBox(mount, layout, link)
    if (fromMount) return fromMount
  }

  const sentences = translationScrollEl.querySelectorAll<HTMLElement>(
    `.translation-page[data-page-number="${link.pageNumber}"] .translation-overlay-sentence.is-active, .translation-page[data-page-number="${link.pageNumber}"] .translation-mirror-sentence.is-active`
  )
  const fromSentences = measureUnionViewportBox(Array.from(sentences, el => el.getBoundingClientRect()))
  if (fromSentences) return mergeHorizontalColumnIntoBox(fromSentences, mount, layout, link)

  const polygons = translationScrollEl.querySelectorAll<HTMLElement>(
    `.translation-page[data-page-number="${link.pageNumber}"] .translation-sentence-polygon`
  )
  const fromPolygons = measureUnionViewportBox(Array.from(polygons, el => el.getBoundingClientRect()))
  if (fromPolygons) return mergeHorizontalColumnIntoBox(fromPolygons, mount, layout, link)

  const fromSelection = measureSelectionBoxInsideContainer(translationScrollEl)
  if (fromSelection) return fromSelection

  return measureLayoutRectsAsViewportBox(mount, layout, link)
}

/** 检测目标高亮节点是否已在对应分栏 DOM 中完成挂载，供跨页跳转后等待居中对齐。 */
export function isCenterTargetDomReady({
  activeLink,
  viewMode,
  scrollSyncLocked,
  pdfScrollEl,
  translationScrollEl
}: {
  activeLink: CenterableSentenceLink
  viewMode: SplitPaneViewMode
  scrollSyncLocked: boolean
  pdfScrollEl: HTMLElement | null
  translationScrollEl: HTMLElement | null
}): boolean {
  const panes = resolvePanesToCenter({
    viewMode,
    scrollSyncLocked,
    origin: activeLink.origin
  })
  const needLeft = panes.centerLeft && !activeLink.suppressLeftOverlay
  const needRight = panes.centerRight && !activeLink.suppressRightOverlay && activeLink.sentenceIds.length > 0

  if (needLeft) {
    if (!pdfScrollEl) return false
    const leftHighlight = pdfScrollEl.querySelector(
      `.pdf-page[data-page-number="${activeLink.pageNumber}"] .pdf-sentence-highlight`
    )
    if (!leftHighlight) return false
  }
  if (needRight) {
    if (!translationScrollEl) return false
    const rightHighlight =
      translationScrollEl.querySelector(
        `.translation-page[data-page-number="${activeLink.pageNumber}"] .translation-overlay-sentence.is-active`
      ) ??
      translationScrollEl.querySelector(
        `.translation-page[data-page-number="${activeLink.pageNumber}"] .translation-mirror-sentence.is-active`
      )
    if (!rightHighlight) return false
  }
  return needLeft || needRight
}

const SCROLL_ABORT_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' '
])

const activeContainerCleanups = new WeakMap<HTMLElement, () => void>()

export function cancelActiveContainerAnimations(
  ...elements: Array<HTMLElement | null | undefined>
): void {
  for (const el of elements) {
    cancelActiveContainerAnimation(el)
  }
}

function cancelActiveContainerAnimation(el: HTMLElement | null | undefined): void {
  if (!el) return
  const stop = activeContainerCleanups.get(el)
  if (stop) {
    activeContainerCleanups.delete(el)
    stop()
  }
}

function commitSynchronously(fn: () => void): void {
  try {
    flushSync(fn)
  } catch {
    fn()
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
}

function attachUserScrollAbort(
  scrollEls: readonly HTMLElement[],
  onAbort: () => void
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (SCROLL_ABORT_KEYS.has(event.key)) {
      onAbort()
    }
  }
  for (const el of scrollEls) {
    el.addEventListener('wheel', onAbort, { capture: true, passive: true })
    el.addEventListener('pointerdown', onAbort, { capture: true, passive: true })
    el.addEventListener('touchstart', onAbort, { capture: true, passive: true })
  }
  window.addEventListener('keydown', handleKeyDown, true)
  return () => {
    for (const el of scrollEls) {
      el.removeEventListener('wheel', onAbort, true)
      el.removeEventListener('pointerdown', onAbort, true)
      el.removeEventListener('touchstart', onAbort, true)
    }
    window.removeEventListener('keydown', handleKeyDown, true)
  }
}

function measurePaneTargetBox(
  kind: 'left' | 'right',
  scrollEl: HTMLElement,
  activeLink: CenterableSentenceLink,
  layouts: ReadonlyMap<number, PageLayoutResult> | undefined,
  preferLayoutMount: boolean
): ViewportBox | null {
  return kind === 'left'
    ? measureLeftTargetBox(scrollEl, activeLink, layouts, preferLayoutMount)
    : measureRightTargetBox(scrollEl, activeLink, layouts, preferLayoutMount)
}

interface PanPaneEntry {
  kind: 'left' | 'right'
  scrollEl: HTMLElement
  startTop: number
  startLeft: number
  targetTop: number
  targetLeft: number
}

function animateCenterActiveSentence(
  {
    activeLink,
    viewMode,
    scrollSyncLocked,
    pdfScrollEl,
    translationScrollEl,
    layouts,
    preferLayoutMount = false,
    onBeforeLeftScroll,
    onSuppressDualSync
  }: CenterActiveSentenceOptions,
  onDone?: () => void
): () => void {
  const resolved = resolvePanesToCenter({
    viewMode,
    scrollSyncLocked,
    origin: activeLink.origin
  })
  const centerLeft = resolved.centerLeft
  const centerRight = resolved.centerRight && !activeLink.suppressRightOverlay

  if (!centerLeft && !centerRight) {
    onDone?.()
    return () => {}
  }

  const mode: CenteringMode = activeLink.interaction === 'selection' ? 'if-outside-middle-band' : 'always'

  const leftContainer = centerLeft && pdfScrollEl && pdfScrollEl.clientHeight > 4 ? readScrollContainerBox(pdfScrollEl) : null
  const rightContainer =
    centerRight && translationScrollEl && translationScrollEl.clientHeight > 4
      ? readScrollContainerBox(translationScrollEl)
      : null

  const leftTarget =
    leftContainer && pdfScrollEl ? measureLeftTargetBox(pdfScrollEl, activeLink, layouts, preferLayoutMount) : null
  const rightTarget =
    rightContainer && translationScrollEl
      ? measureRightTargetBox(translationScrollEl, activeLink, layouts, preferLayoutMount)
      : null

  let leftDecision =
    leftContainer && leftTarget ? computeCenteringScrollTarget(leftContainer, leftTarget, mode) : null
  let rightDecision =
    rightContainer && rightTarget ? computeCenteringScrollTarget(rightContainer, rightTarget, mode) : null

  // 锁定双栏模式下进行划选：只要任一侧超出画面中间舒适带，就双侧一并居中保持对照关系；都在中间带内则均不动。
  if (viewMode === 'dual' && scrollSyncLocked && mode === 'if-outside-middle-band') {
    const anyShouldScroll = Boolean(leftDecision?.shouldScroll || rightDecision?.shouldScroll)
    if (!anyShouldScroll) {
      onDone?.()
      return () => {}
    }
    if (leftContainer && leftTarget) {
      leftDecision = computeCenteringScrollTarget(leftContainer, leftTarget, 'always')
    }
    if (rightContainer && rightTarget) {
      rightDecision = computeCenteringScrollTarget(rightContainer, rightTarget, 'always')
    }
  }

  const entries: PanPaneEntry[] = []
  if (leftDecision?.shouldScroll && pdfScrollEl) {
    entries.push({
      kind: 'left',
      scrollEl: pdfScrollEl,
      startTop: pdfScrollEl.scrollTop,
      startLeft: pdfScrollEl.scrollLeft,
      targetTop: leftDecision.top,
      targetLeft: leftDecision.left
    })
  }
  if (rightDecision?.shouldScroll && translationScrollEl) {
    entries.push({
      kind: 'right',
      scrollEl: translationScrollEl,
      startTop: translationScrollEl.scrollTop,
      startLeft: translationScrollEl.scrollLeft,
      targetTop: rightDecision.top,
      targetLeft: rightDecision.left
    })
  }
  if (entries.length === 0) {
    onDone?.()
    return () => {}
  }

  for (const entry of entries) {
    cancelActiveContainerAnimation(entry.scrollEl)
  }

  const maxDistance = Math.max(
    ...entries.map(entry => Math.hypot(entry.targetLeft - entry.startLeft, entry.targetTop - entry.startTop))
  )

  if (prefersReducedMotion() || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function' || maxDistance <= 1) {
    if (viewMode === 'dual' && scrollSyncLocked) {
      onSuppressDualSync?.(300)
    }
    for (const entry of entries) {
      if (entry.kind === 'left') onBeforeLeftScroll?.()
      entry.scrollEl.scrollTop = entry.targetTop
      entry.scrollEl.scrollLeft = entry.targetLeft
    }
    onDone?.()
    return () => {}
  }

  const durationMs = computeSmoothScrollDurationMs(maxDistance)
  if (viewMode === 'dual' && scrollSyncLocked) {
    onSuppressDualSync?.(durationMs + 250)
  }

  let finished = false
  let rafId: number | null = null
  let releaseAbort: (() => void) | null = null

  const stop = (notifyDone: boolean): void => {
    if (finished) return
    finished = true
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    releaseAbort?.()
    releaseAbort = null
    for (const entry of entries) {
      delete entry.scrollEl.dataset.sentenceCentering
      if (activeContainerCleanups.get(entry.scrollEl) === cancelFn) {
        activeContainerCleanups.delete(entry.scrollEl)
      }
    }
    if (notifyDone) onDone?.()
  }

  const cancelFn = (): void => {
    stop(true)
  }

  const scrollEls = entries.map(entry => entry.scrollEl)
  const positions = entries.map(entry => ({ top: entry.startTop, left: entry.startLeft }))
  releaseAbort = attachUserScrollAbort(scrollEls, cancelFn)
  for (const scrollEl of scrollEls) {
    scrollEl.dataset.sentenceCentering = 'true'
    activeContainerCleanups.set(scrollEl, cancelFn)
  }

  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const tick = (now: number): void => {
    if (finished) return
    // 原生定位或另一条导航可直接改写滚动位置，不一定派发 wheel 或 pointerdown。
    // 比对上帧实际位置，避免旧动画的最后几帧把刚移入视口的文字推回屏幕外。
    if (scrollEls.some((el, i) =>
      Math.abs(el.scrollTop - positions[i].top) > 0.5 || Math.abs(el.scrollLeft - positions[i].left) > 0.5
    )) {
      stop(true)
      return
    }
    const raw = clamp((now - startTime) / durationMs, 0, 1)
    const eased = easeOutQuart(raw)
    for (const entry of entries) {
      if (entry.kind === 'left') onBeforeLeftScroll?.()
      entry.scrollEl.scrollTop = entry.startTop + (entry.targetTop - entry.startTop) * eased
      entry.scrollEl.scrollLeft = entry.startLeft + (entry.targetLeft - entry.startLeft) * eased
    }
    scrollEls.forEach((el, i) => {
      positions[i].top = el.scrollTop
      positions[i].left = el.scrollLeft
    })
    if (raw >= 1) {
      stop(true)
      return
    }
    rafId = window.requestAnimationFrame(tick)
  }

  rafId = window.requestAnimationFrame(tick)
  return cancelFn
}

/**
 * 按当前视图模式、双栏锁定状态和交互类型（点击 vs 划选），将选中或点击的句段居中到对应面板视口中心。
 */
export function centerActiveSentenceInPanes(options: CenterActiveSentenceOptions): void {
  animateCenterActiveSentence(options)
}

export function resolveEffectiveCenterPaneWidth({
  viewMode,
  scrollSyncLocked,
  origin,
  suppressRightOverlay,
  pdfScrollEl,
  translationScrollEl
}: {
  viewMode: SplitPaneViewMode
  scrollSyncLocked: boolean
  origin: 'left' | 'right'
  suppressRightOverlay?: boolean
  pdfScrollEl: HTMLElement | null
  translationScrollEl: HTMLElement | null
}): number {
  const resolved = resolvePanesToCenter({ viewMode, scrollSyncLocked, origin })
  const centerLeft = resolved.centerLeft
  const centerRight = resolved.centerRight && !suppressRightOverlay
  const widths: number[] = []
  if (centerLeft && pdfScrollEl && pdfScrollEl.clientWidth > 120) {
    widths.push(pdfScrollEl.clientWidth)
  }
  if (centerRight && translationScrollEl && translationScrollEl.clientWidth > 120) {
    widths.push(translationScrollEl.clientWidth)
  }
  return widths.length > 0 ? Math.min(...widths) : 0
}

export function isPageMountsScaledToWidth({
  pageNumber,
  expectedWidth,
  centerLeft,
  centerRight,
  pdfScrollEl,
  translationScrollEl
}: {
  pageNumber: number
  expectedWidth: number
  centerLeft: boolean
  centerRight: boolean
  pdfScrollEl: HTMLElement | null
  translationScrollEl: HTMLElement | null
}): boolean {
  if (!Number.isFinite(expectedWidth) || expectedWidth <= 0) return false
  let checked = 0
  if (centerLeft && pdfScrollEl) {
    const mount = pdfScrollEl.querySelector<HTMLElement>(
      `.pdf-page[data-page-number="${pageNumber}"] .pdf-page-mount`
    )
    if (!mount) return false
    checked += 1
    if (Math.abs(mount.getBoundingClientRect().width - expectedWidth) > 4) return false
  }
  if (centerRight && translationScrollEl) {
    const mount = translationScrollEl.querySelector<HTMLElement>(
      `.translation-page[data-page-number="${pageNumber}"] .translation-page-mount`
    )
    if (!mount) return false
    checked += 1
    if (Math.abs(mount.getBoundingClientRect().width - expectedWidth) > 4) return false
  }
  return checked > 0
}

interface FlipPaneState {
  kind: 'left' | 'right'
  scrollEl: HTMLElement
  stageEl: HTMLElement
  contentEl: HTMLElement
  startVx: number
  startVy: number
  endVx: number
  endVy: number
  baseOffsetX: number
  baseOffsetY: number
  localX: number
  localY: number
  invScale: number
  lastFrame: FlipZoomFrameResult
  restored: boolean
}

function restoreFlipPane(state: FlipPaneState, compensateScroll: boolean): void {
  if (state.restored) return
  state.restored = true
  const { scrollEl, stageEl, contentEl, lastFrame, baseOffsetX, baseOffsetY } = state
  let compensatedTop: number | null = null
  let compensatedLeft: number | null = null
  if (compensateScroll && lastFrame.scale > 0 && lastFrame.scale < 0.999) {
    const localY0 = (-baseOffsetY - lastFrame.ty) / lastFrame.scale
    const localX0 = (-baseOffsetX - lastFrame.tx) / lastFrame.scale
    compensatedTop = scrollEl.scrollTop + (localY0 + baseOffsetY)
    compensatedLeft = scrollEl.scrollLeft + (localX0 + baseOffsetX)
  }
  contentEl.style.transform = ''
  contentEl.style.transformOrigin = ''
  contentEl.style.willChange = ''
  contentEl.style.width = ''
  stageEl.style.width = ''
  stageEl.style.height = ''
  stageEl.style.overflow = ''
  delete scrollEl.dataset.focusZoomAnimating
  if (compensatedTop !== null && compensatedLeft !== null) {
    const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
    const maxLeft = Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth)
    scrollEl.scrollTop = clamp(compensatedTop, 0, maxTop)
    scrollEl.scrollLeft = clamp(compensatedLeft, 0, maxLeft)
  }
}

/**
 * 调度聚焦缩放与居中：点击句子/引文时，如当前阅读栏明显窄于视口，通过同帧 FLIP（First-Last-Invert-Play）
 * 将“倍率适度放大”、“聚焦当前阅读栏”与“居中到视口中央”融合为一段连贯的平滑镜头推移；
 * 无需缩放或拖选场景则双侧帧级同步滑入视口中心，且用户一旦主动滚轮/点击/触控立刻无跳变让步。
 */
export function scheduleFocusAndCenterActiveSentence(
  options: ScheduleFocusAndCenterOptions,
  lifecycle?: FocusCenterLifecycle
): () => void {
  const {
    activeLink,
    viewMode,
    scrollSyncLocked,
    pdfScrollEl,
    translationScrollEl,
    layouts,
    getScale,
    setScale,
    onBeforeLeftScroll,
    onSuppressDualSync
  } = options

  const resolved = resolvePanesToCenter({
    viewMode,
    scrollSyncLocked,
    origin: activeLink.origin
  })
  const centerLeft = resolved.centerLeft
  const centerRight = resolved.centerRight && !activeLink.suppressRightOverlay
  if (!centerLeft && !centerRight) {
    lifecycle?.onDone?.()
    return () => {}
  }

  const layout = layouts?.get(activeLink.pageNumber)
  const paneClientWidth = resolveEffectiveCenterPaneWidth({
    viewMode,
    scrollSyncLocked,
    origin: activeLink.origin,
    suppressRightOverlay: activeLink.suppressRightOverlay,
    pdfScrollEl,
    translationScrollEl
  })
  const currentScale = getScale ? getScale() : Number.NaN
  const desiredScale =
    getScale && setScale
      ? computeColumnFocusScale({
          layout,
          activeLink,
          currentScale,
          paneClientWidth,
          viewMode
        })
      : null

  let cancelled = false
  let rafId: number | null = null
  let activeStopFn: (() => void) | null = null

  const cancelAll = (): void => {
    if (cancelled) return
    cancelled = true
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    activeStopFn?.()
    activeStopFn = null
  }

  if (desiredScale === null || !layout || !setScale || !Number.isFinite(currentScale) || currentScale <= 0) {
    rafId = window.requestAnimationFrame(() => {
      rafId = null
      if (cancelled) return
      activeStopFn = animateCenterActiveSentence(options, lifecycle?.onDone)
    })
    return cancelAll
  }

  rafId = window.requestAnimationFrame(() => {
    rafId = null
    if (cancelled) return

    const activePanes: Array<{ kind: 'left' | 'right'; scrollEl: HTMLElement }> = []
    if (centerLeft && pdfScrollEl && pdfScrollEl.clientHeight > 4) {
      activePanes.push({ kind: 'left', scrollEl: pdfScrollEl })
    }
    if (centerRight && translationScrollEl && translationScrollEl.clientHeight > 4) {
      activePanes.push({ kind: 'right', scrollEl: translationScrollEl })
    }
    if (activePanes.length === 0) {
      lifecycle?.onDone?.()
      return
    }

    // 清理同容器遗留动画，确保 FIRST 测量基于无临时 transform 的真实坐标。
    cancelActiveContainerAnimation(pdfScrollEl)
    cancelActiveContainerAnimation(translationScrollEl)

    // 1. FIRST: 缩放提交前记录各面板目标中心的当前视口内相对坐标
    const firstByKind = new Map<'left' | 'right', { startVx: number; startVy: number }>()
    for (const pane of activePanes) {
      const target0 = measurePaneTargetBox(pane.kind, pane.scrollEl, activeLink, layouts, true)
      if (!target0) continue
      const rect0 = pane.scrollEl.getBoundingClientRect()
      const innerLeft0 = rect0.left + pane.scrollEl.clientLeft
      const innerTop0 = rect0.top + pane.scrollEl.clientTop
      firstByKind.set(pane.kind, {
        startVx: (target0.left + target0.right) / 2 - innerLeft0,
        startVy: (target0.top + target0.bottom) / 2 - innerTop0
      })
    }
    const prevLeftTop = pdfScrollEl?.scrollTop ?? 0
    const prevRightTop = translationScrollEl?.scrollTop ?? 0

    // 2. LAST: 同帧提交目标缩放倍率，同时更新双栏页框尺寸与双缓冲 PDF 后台高清渲染
    if (viewMode === 'dual' && scrollSyncLocked) {
      onSuppressDualSync?.(1400)
    }
    onBeforeLeftScroll?.()
    commitSynchronously(() => {
      setScale(desiredScale, { skipAnchor: true })
    })
    if (cancelled) return

    const expectedWidth = layout.naturalWidth * desiredScale
    const scaledReady = isPageMountsScaledToWidth({
      pageNumber: activeLink.pageNumber,
      expectedWidth,
      centerLeft,
      centerRight,
      pdfScrollEl,
      translationScrollEl
    })

    if (!scaledReady) {
      // 极端异步布局延迟时的兜底轮询路径
      let releaseFallbackAbort: (() => void) | null = null
      const clearFallbackHooks = (): void => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId)
          rafId = null
        }
        releaseFallbackAbort?.()
        releaseFallbackAbort = null
      }
      const abortFallback = (): void => {
        cancelled = true
        clearFallbackHooks()
        for (const pane of activePanes) {
          if (activeContainerCleanups.get(pane.scrollEl) === abortFallback) {
            activeContainerCleanups.delete(pane.scrollEl)
          }
        }
        lifecycle?.onDone?.()
      }
      const stopFallback = (): void => {
        clearFallbackHooks()
        for (const pane of activePanes) {
          if (activeContainerCleanups.get(pane.scrollEl) === abortFallback) {
            activeContainerCleanups.delete(pane.scrollEl)
          }
        }
      }
      releaseFallbackAbort = attachUserScrollAbort(
        activePanes.map(p => p.scrollEl),
        abortFallback
      )
      for (const pane of activePanes) {
        activeContainerCleanups.set(pane.scrollEl, abortFallback)
      }
      activeStopFn = stopFallback

      const pollReady = (attempt: number): void => {
        rafId = null
        if (cancelled) return
        const ready = isPageMountsScaledToWidth({
          pageNumber: activeLink.pageNumber,
          expectedWidth,
          centerLeft,
          centerRight,
          pdfScrollEl,
          translationScrollEl
        })
        if (ready || attempt >= 24) {
          stopFallback()
          if (viewMode === 'dual' && !scrollSyncLocked && currentScale > 0) {
            const ratio = desiredScale / currentScale
            if (!centerRight && translationScrollEl) {
              const maxR = Math.max(0, translationScrollEl.scrollHeight - translationScrollEl.clientHeight)
              translationScrollEl.scrollTop = clamp(prevRightTop * ratio, 0, maxR)
            }
            if (!centerLeft && pdfScrollEl) {
              onBeforeLeftScroll?.()
              const maxL = Math.max(0, pdfScrollEl.scrollHeight - pdfScrollEl.clientHeight)
              pdfScrollEl.scrollTop = clamp(prevLeftTop * ratio, 0, maxL)
            }
          }
          activeStopFn = animateCenterActiveSentence({ ...options, preferLayoutMount: true }, lifecycle?.onDone)
          return
        }
        rafId = window.requestAnimationFrame(() => pollReady(attempt + 1))
      }
      rafId = window.requestAnimationFrame(() => pollReady(0))
      return
    }

    if (viewMode === 'dual' && !scrollSyncLocked && currentScale > 0) {
      const ratio = desiredScale / currentScale
      if (!centerRight && translationScrollEl) {
        const maxR = Math.max(0, translationScrollEl.scrollHeight - translationScrollEl.clientHeight)
        translationScrollEl.scrollTop = clamp(prevRightTop * ratio, 0, maxR)
      }
      if (!centerLeft && pdfScrollEl) {
        onBeforeLeftScroll?.()
        const maxL = Math.max(0, pdfScrollEl.scrollHeight - pdfScrollEl.clientHeight)
        pdfScrollEl.scrollTop = clamp(prevLeftTop * ratio, 0, maxL)
      }
    }

    if (prefersReducedMotion() || typeof window.requestAnimationFrame !== 'function') {
      for (const pane of activePanes) {
        const box1 = readScrollContainerBox(pane.scrollEl)
        const target1 = measurePaneTargetBox(pane.kind, pane.scrollEl, activeLink, layouts, true)
        if (!target1) continue
        const decision = computeCenteringScrollTarget(box1, target1, 'always')
        if (decision.shouldScroll) {
          if (pane.kind === 'left') onBeforeLeftScroll?.()
          pane.scrollEl.scrollTop = decision.top
          pane.scrollEl.scrollLeft = decision.left
        }
      }
      lifecycle?.onDone?.()
      return
    }

    // 3. INVERT: 锁定舞台宽高、定位到终态居中偏移，并施加以 `0` 为起点的视觉逆变换（0 跳动）
    const invScale = clamp(currentScale / desiredScale, 0.1, 1)
    const flipStates: FlipPaneState[] = []
    for (const pane of activePanes) {
      const { scrollEl, kind } = pane
      const container1 = readScrollContainerBox(scrollEl)
      const target1 = measurePaneTargetBox(kind, scrollEl, activeLink, layouts, true)
      if (!target1) continue

      const decision = computeCenteringScrollTarget(container1, target1, 'always')
      const finalTop = decision.shouldScroll ? decision.top : scrollEl.scrollTop
      const finalLeft = decision.shouldScroll ? decision.left : scrollEl.scrollLeft

      const contentSelector = kind === 'left' ? '.pdf-pages' : '.translation-pages'
      const stageSelector = kind === 'left' ? '.pdf-scroll-stage' : '.translation-scroll-stage'
      const contentEl = scrollEl.querySelector<HTMLElement>(contentSelector)
      const stageEl = scrollEl.querySelector<HTMLElement>(stageSelector)
      if (!contentEl || !stageEl) {
        if (kind === 'left') onBeforeLeftScroll?.()
        scrollEl.scrollTop = finalTop
        scrollEl.scrollLeft = finalLeft
        continue
      }

      const contentW = contentEl.getBoundingClientRect().width
      const stageW = scrollEl.scrollWidth
      const stageH = scrollEl.scrollHeight
      contentEl.style.width = `${contentW}px`
      stageEl.style.width = `${stageW}px`
      stageEl.style.height = `${stageH}px`
      stageEl.style.overflow = 'hidden'
      scrollEl.dataset.focusZoomAnimating = 'true'
      if (kind === 'left') onBeforeLeftScroll?.()
      scrollEl.scrollTop = finalTop
      scrollEl.scrollLeft = finalLeft

      const rootRect1 = scrollEl.getBoundingClientRect()
      const innerLeft1 = rootRect1.left + scrollEl.clientLeft
      const innerTop1 = rootRect1.top + scrollEl.clientTop
      const contentRect1 = contentEl.getBoundingClientRect()
      const targetAtFinal = measurePaneTargetBox(kind, scrollEl, activeLink, layouts, true)
      const first = firstByKind.get(kind)

      const endVx = targetAtFinal ? (targetAtFinal.left + targetAtFinal.right) / 2 - innerLeft1 : (first?.startVx ?? 0)
      const endVy = targetAtFinal ? (targetAtFinal.top + targetAtFinal.bottom) / 2 - innerTop1 : (first?.startVy ?? 0)
      const localX = targetAtFinal ? (targetAtFinal.left + targetAtFinal.right) / 2 - contentRect1.left : 0
      const localY = targetAtFinal ? (targetAtFinal.top + targetAtFinal.bottom) / 2 - contentRect1.top : 0
      const baseOffsetX = contentRect1.left - innerLeft1
      const baseOffsetY = contentRect1.top - innerTop1
      const startVx = first ? first.startVx : endVx
      const startVy = first ? first.startVy : endVy

      const frame0 = computeFlipZoomFrame({
        invScale,
        startVx,
        startVy,
        endVx,
        endVy,
        baseOffsetX,
        baseOffsetY,
        localX,
        localY,
        progress: 0
      })

      contentEl.style.transformOrigin = '0 0'
      contentEl.style.willChange = 'transform'
      contentEl.style.transform = `translate3d(${frame0.tx}px, ${frame0.ty}px, 0) scale(${frame0.scale})`

      flipStates.push({
        kind,
        scrollEl,
        stageEl,
        contentEl,
        startVx,
        startVy,
        endVx,
        endVy,
        baseOffsetX,
        baseOffsetY,
        localX,
        localY,
        invScale,
        lastFrame: frame0,
        restored: false
      })
    }

    if (flipStates.length === 0) {
      lifecycle?.onDone?.()
      return
    }

    // 4. PLAY: 单段 60fps 镜头放大+平滑居中过渡
    const maxTravelPx = Math.max(
      ...flipStates.map(s => Math.hypot(s.endVx - s.startVx, s.endVy - s.startVy)),
      120
    )
    const durationMs = Math.round(clamp(280 + maxTravelPx * 0.14, 300, 360))
    if (viewMode === 'dual' && scrollSyncLocked) {
      onSuppressDualSync?.(durationMs + 280)
    }

    let animationEnded = false
    let releaseFlipAbort: (() => void) | null = null

    const finishFlip = (interrupted: boolean): void => {
      if (animationEnded) return
      animationEnded = true
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      releaseFlipAbort?.()
      releaseFlipAbort = null
      if (viewMode === 'dual' && scrollSyncLocked && !interrupted) {
        onSuppressDualSync?.(180)
      }
      for (const state of flipStates) {
        if (activeContainerCleanups.get(state.scrollEl) === abortFlip) {
          activeContainerCleanups.delete(state.scrollEl)
        }
        restoreFlipPane(state, interrupted)
        if (!interrupted) {
          state.scrollEl.dispatchEvent(new Event('scroll'))
        }
      }
      lifecycle?.onDone?.()
    }

    const abortFlip = (): void => {
      cancelled = true
      finishFlip(true)
    }

    const flipScrollEls = flipStates.map(s => s.scrollEl)
    releaseFlipAbort = attachUserScrollAbort(flipScrollEls, abortFlip)
    for (const scrollEl of flipScrollEls) {
      activeContainerCleanups.set(scrollEl, abortFlip)
    }
    activeStopFn = abortFlip

    const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const tick = (now: number): void => {
      if (cancelled || animationEnded) return
      const raw = clamp((now - startTime) / durationMs, 0, 1)
      for (const state of flipStates) {
        const frame = computeFlipZoomFrame({
          invScale: state.invScale,
          startVx: state.startVx,
          startVy: state.startVy,
          endVx: state.endVx,
          endVy: state.endVy,
          baseOffsetX: state.baseOffsetX,
          baseOffsetY: state.baseOffsetY,
          localX: state.localX,
          localY: state.localY,
          progress: raw
        })
        state.lastFrame = frame
        state.contentEl.style.transform = `translate3d(${frame.tx}px, ${frame.ty}px, 0) scale(${frame.scale})`
      }
      if (raw >= 1) {
        finishFlip(false)
        return
      }
      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
  })

  return cancelAll
}
