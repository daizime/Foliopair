import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PageLayoutResult } from '../reader/layout-analysis'
import type { PaneStudyHandle } from '../reader/SplitPdfPane'
import type { ReferencePeekState } from './SelectionCompanionBar'
import {
  extractReferenceTargets,
  findReferenceMatchInPages,
  type ReferencePageSource,
  type ReferencePeekMatch,
  type ReferenceTarget
} from './reference-peek'

// 工作区切换文献时需要先清理速览；分栏句柄则在工作区初始化之后才可用。
export function useReferencePeekState() {
  const [peekState, setPeekState] = useState<ReferencePeekState | null>(null)
  const [peekPinned, setPeekPinned] = useState(false)
  const [returnTarget, setReturnTarget] = useState<{ paneId: string; pageNumber: number } | null>(null)
  const peekPaneIdRef = useRef<string | null>(null)
  const peekRequestIdRef = useRef(0)

  const dismissPeek = useCallback(() => {
    peekRequestIdRef.current += 1
    setPeekState(null)
  }, [])
  const closePeek = useCallback(() => {
    dismissPeek()
    setPeekPinned(false)
  }, [dismissPeek])
  const resetPeek = useCallback(() => {
    closePeek()
    peekPaneIdRef.current = null
    setReturnTarget(null)
  }, [closePeek])

  return {
    peekState, peekPinned, returnTarget, peekPaneIdRef, peekRequestIdRef,
    setPeekState, setPeekPinned, setReturnTarget, dismissPeek, closePeek, resetPeek
  }
}

interface ReferencePeekOptions {
  state: ReturnType<typeof useReferencePeekState>
  quoteText?: string
  paneId: string
  resolvePaneHandle(paneId: string): PaneStudyHandle | null
  pdfScrollEl: HTMLDivElement | null
  translationScrollEl: HTMLDivElement | null
}

/** 只取原始句子，不将翻译阶段的公式标记写入题注或上下文。 */
export function getBlockPlainText(block: PageLayoutResult['blocks'][number]): string {
  return block.sentences.map(sentence => sentence.text).join(' ').replace(/\s+/g, ' ').trim()
}

function referencePage(layout: PageLayoutResult): ReferencePageSource {
  const blocks = layout.blocks.map(block => ({
    kind: block.kind, text: getBlockPlainText(block), bounds: block.bounds
  }))
  return { text: blocks.map(block => block.text).join('\n'), blocks }
}

export function useReferencePeek({
  state, quoteText, paneId, resolvePaneHandle, pdfScrollEl, translationScrollEl
}: ReferencePeekOptions) {
  const {
    peekState, peekPinned, returnTarget, peekPaneIdRef, peekRequestIdRef,
    setPeekState, setReturnTarget, dismissPeek, closePeek
  } = state
  const referenceTargets = useMemo(() => quoteText ? extractReferenceTargets(quoteText) : [], [quoteText])

  const handlePeekReference = useCallback((target: ReferenceTarget): void => {
    const handle = resolvePaneHandle(paneId)
    if (!handle) return
    const targetDocId = handle.documentId
    peekPaneIdRef.current = paneId
    const reqId = ++peekRequestIdRef.current
    const currentPage = handle.getPageNumber()
    const totalPages = handle.getPageCount()
    const isTargetStillAlive = (): boolean =>
      peekRequestIdRef.current === reqId && resolvePaneHandle(paneId)?.documentId === targetDocId

    const attachFigureThumbnail = async (match: ReferencePeekMatch): Promise<void> => {
      if (target.kind !== 'figure' && target.kind !== 'table') return
      const liveHandle = resolvePaneHandle(paneId)
      if (!liveHandle || liveHandle.documentId !== targetDocId) return
      let captionBounds = match.captionBounds
      let layout = liveHandle.getLayouts().get(match.pageNumber)
      if (!layout) {
        const analyzed = await liveHandle.analyzePage(match.pageNumber).catch(() => null)
        if (!isTargetStillAlive()) return
        if (analyzed) {
          liveHandle.applyAnalyzedLayout(match.pageNumber, analyzed)
          layout = analyzed
        }
      }
      if (!captionBounds && layout) {
        const page = new Map([[match.pageNumber, referencePage(layout)]])
        captionBounds = findReferenceMatchInPages(target, page, currentPage)?.captionBounds
      }
      // 用章节标题和正文段落约束图表裁剪，避免把相邻正文一起截入速览。
      const naturalWidth = layout?.naturalWidth ?? 0
      const obstacleBounds = layout?.blocks
        .filter(block => block.kind === 'heading' || (
          block.kind === 'paragraph' && getBlockPlainText(block).length >= 55 &&
          naturalWidth > 0 && block.displayBounds.width / naturalWidth >= 0.28
        ))
        .map(block => block.bounds)
      const imageDataUrl = await liveHandle
        .renderRegionPreview(match.pageNumber, target.kind, captionBounds, obstacleBounds)
        .catch(() => null)
      if (!imageDataUrl || !isTargetStillAlive()) return
      setPeekState(prev => prev?.match === match
        ? { ...prev, match: { ...match, captionBounds, imageDataUrl } }
        : prev)
    }

    const showMatch = (match: ReferencePeekMatch): void => {
      setPeekState({ loading: false, target, match })
      void attachFigureThumbnail(match)
    }
    const pages = new Map<number, ReferencePageSource>()
    for (const [number, layout] of handle.getLayouts()) pages.set(number, referencePage(layout))
    const immediate = findReferenceMatchInPages(target, pages, currentPage)
    if (immediate) {
      showMatch(immediate)
      return
    }

    setPeekState({ loading: true, target, match: null })
    void (async () => {
      // 参考文献从文末查找，图表从文首查找。跳过已检查过的版面。
      for (let index = 0; index < totalPages; index += 1) {
        if (!isTargetStillAlive()) return
        const number = target.kind === 'citation' ? totalPages - index : index + 1
        if (pages.has(number)) continue
        const text = await handle.extractPageText(number).catch(() => null)
        if (!isTargetStillAlive()) return
        if (!text) continue
        const found = findReferenceMatchInPages(target, new Map([[number, { text }]]), currentPage)
        if (found) {
          showMatch(found)
          return
        }
      }
      if (isTargetStillAlive()) setPeekState({ loading: false, target, match: null })
    })()
  }, [paneId, resolvePaneHandle, peekPaneIdRef, peekRequestIdRef, setPeekState])

  const handleJumpToPage = useCallback((targetPage: number, fromPage?: number): void => {
    const targetPaneId = peekPaneIdRef.current ?? paneId
    if (fromPage && fromPage !== targetPage) {
      setReturnTarget({ paneId: targetPaneId, pageNumber: fromPage })
    }
    resolvePaneHandle(targetPaneId)?.navigateToPage(targetPage)
    closePeek()
  }, [paneId, resolvePaneHandle, peekPaneIdRef, setReturnTarget, closePeek])

  const handleReturnToPage = useCallback((): void => {
    if (!returnTarget) return
    resolvePaneHandle(returnTarget.paneId)?.navigateToPage(returnTarget.pageNumber)
    setReturnTarget(null)
  }, [returnTarget, resolvePaneHandle, setReturnTarget])

  useEffect(() => {
    if (!peekState || peekPinned) return
    const scrolls = resolvePaneHandle(peekPaneIdRef.current ?? paneId)?.getScrollElements() ?? {
      pdf: pdfScrollEl, translation: translationScrollEl
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (!target || target.closest('.study-companion-dock')) return
      if (target.closest('.reader-panel, .translation-panel')) dismissPeek()
    }
    const listeners = [scrolls.pdf, scrolls.translation].map(element => {
      const start = element?.scrollTop ?? 0
      const onScroll = (): void => {
        if (element && Math.abs(element.scrollTop - start) > 120) dismissPeek()
      }
      element?.addEventListener('scroll', onScroll, { passive: true })
      return () => element?.removeEventListener('scroll', onScroll)
    })
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      for (const remove of listeners) remove()
    }
  }, [peekState, peekPinned, paneId, resolvePaneHandle, pdfScrollEl, translationScrollEl, peekPaneIdRef, dismissPeek])

  return { referenceTargets, handlePeekReference, handleJumpToPage, handleReturnToPage }
}
