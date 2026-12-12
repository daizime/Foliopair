import type { AiMessageCitation } from '../../../../shared/contracts'
import { scoreQuoteMatch } from '../../../../shared/rag-tokens'
import { computeStableTranslationBlockKey, type AnalyzedSentence, type PageLayoutResult } from '../reader/layout-analysis'
import type { PageRect } from '../reader/pdf-geometry'
import type { SplitPaneViewMode } from '../reader/split-panes'
import type { ActiveSentenceLink } from '../translation/pane-translation-helpers'
import {
  isCenterTargetDomReady,
  resolvePanesToCenter,
  scheduleFocusAndCenterActiveSentence
} from '../translation/sentence-centering'

export interface CitationFocusTarget {
  pageNumber: number
  sentenceIds: string[]
  blockKeys: string[]
  sourceRects: PageRect[]
  sentenceRects: PageRect[]
  quoteText: string
}

function collectSentenceRects(sentences: readonly AnalyzedSentence[]): PageRect[] {
  const out: PageRect[] = []
  for (const s of sentences) {
    if (s.rects.length > 0) {
      out.push(...s.rects)
    } else {
      out.push(s.bounds)
    }
  }
  return out
}

function blockKeysForSentences(layout: PageLayoutResult, sentences: readonly AnalyzedSentence[]): string[] {
  const blockIds = new Set(sentences.map(s => s.blockId))
  const keys = new Set<string>()
  for (const block of layout.blocks) {
    if (blockIds.has(block.id)) {
      keys.add(computeStableTranslationBlockKey(block))
    }
  }
  return Array.from(keys)
}

function pickBestMatchingSentences(
  candidates: readonly AnalyzedSentence[],
  quoteText: string
): AnalyzedSentence[] {
  if (candidates.length === 0 || !quoteText.trim()) return []
  let bestWindow: AnalyzedSentence[] = []
  let bestScore = 0

  for (let i = 0; i < candidates.length; i += 1) {
    for (let len = 1; len <= 3 && i + len <= candidates.length; len += 1) {
      const windowSlice = candidates.slice(i, i + len)
      const combined = windowSlice.map(s => s.text).join(' ')
      const score = scoreQuoteMatch(quoteText, combined)
      // 同分优先更紧凑的最小跨距（避免单句可命中却选进冗余邻句）
      const effectiveScore = score - (len - 1) * 0.04
      if (effectiveScore > bestScore && score >= 0.5) {
        bestScore = effectiveScore
        bestWindow = windowSlice
      }
    }
  }
  return bestWindow
}

/**
 * 将 AI 引用证据（以及可选的精确双引号摘录文本）解析为当前页版面下的精确句 ID、块键与原文/译文框选矩形。
 */
export function resolveCitationFocusTarget(
  citation: AiMessageCitation,
  layout: PageLayoutResult | null | undefined,
  matchedQuoteText?: string
): CitationFocusTarget {
  const quoteText = matchedQuoteText?.trim() || citation.quoteText
  const fallbackRects = citation.rects.map(({ x, y, width, height }) => ({ x, y, width, height }))
  const fallbackBlockKeys = citation.blockKey ? [citation.blockKey] : []

  if (!layout || !layout.hasText || layout.sentences.length === 0) {
    return {
      pageNumber: citation.pageNumber,
      sentenceIds: [...citation.sentenceIds],
      blockKeys: fallbackBlockKeys,
      sourceRects: fallbackRects,
      sentenceRects: fallbackRects,
      quoteText
    }
  }

  const citSentIdSet = new Set(citation.sentenceIds)
  const blockByKey = new Map(layout.blocks.map(b => [computeStableTranslationBlockKey(b), b]))
  const matchedBlock = citation.blockKey ? blockByKey.get(citation.blockKey) : undefined

  const scopedSentences =
    citSentIdSet.size > 0
      ? layout.sentences.filter(s => citSentIdSet.has(s.id))
      : matchedBlock
        ? matchedBlock.sentences
        : []

  // 若用户点击的是具体双引号短摘录，优先收敛到涵盖该摘录的精确 1-3 句，避免整大段框选过宽
  if (matchedQuoteText?.trim()) {
    const narrowed = pickBestMatchingSentences(scopedSentences, matchedQuoteText)
    const best =
      narrowed.length > 0 ? narrowed : pickBestMatchingSentences(layout.sentences, matchedQuoteText)
    if (best.length > 0) {
      const rects = collectSentenceRects(best)
      const keys = blockKeysForSentences(layout, best)
      return {
        pageNumber: citation.pageNumber,
        sentenceIds: best.map(s => s.id),
        blockKeys: keys.length > 0 ? keys : fallbackBlockKeys,
        sourceRects: rects.length > 0 ? rects : fallbackRects,
        sentenceRects: rects.length > 0 ? rects : fallbackRects,
        quoteText
      }
    }
  }

  if (scopedSentences.length > 0) {
    const rects = collectSentenceRects(scopedSentences)
    const keys = blockKeysForSentences(layout, scopedSentences)
    return {
      pageNumber: citation.pageNumber,
      sentenceIds: scopedSentences.map(s => s.id),
      blockKeys: keys.length > 0 ? keys : fallbackBlockKeys,
      sourceRects: rects.length > 0 ? rects : fallbackRects,
      sentenceRects: rects.length > 0 ? rects : fallbackRects,
      quoteText
    }
  }

  const byCitationText = pickBestMatchingSentences(layout.sentences, citation.quoteText)
  if (byCitationText.length > 0) {
    const rects = collectSentenceRects(byCitationText)
    const keys = blockKeysForSentences(layout, byCitationText)
    return {
      pageNumber: citation.pageNumber,
      sentenceIds: byCitationText.map(s => s.id),
      blockKeys: keys.length > 0 ? keys : fallbackBlockKeys,
      sourceRects: rects.length > 0 ? rects : fallbackRects,
      sentenceRects: rects.length > 0 ? rects : fallbackRects,
      quoteText
    }
  }

  return {
    pageNumber: citation.pageNumber,
    sentenceIds: [...citation.sentenceIds],
    blockKeys: fallbackBlockKeys,
    sourceRects: fallbackRects,
    sentenceRects: fallbackRects,
    quoteText
  }
}

/**
 * 按 F03 三态模式矩阵构造点击 AI 引文/引用标识符后的高亮联动对象：
 * - dual && scrollSyncLocked: 原文 + 译文均框选并自动居中
 * - dual && !scrollSyncLocked: 仅原文框选并自动居中（suppressRightOverlay = true，绝不滚动或框选译文）
 * - source: 原文框选并居中
 * - translation: 译文框选并居中
 */
export function buildCitationActiveLink(options: {
  target: CitationFocusTarget
  viewMode: SplitPaneViewMode
  scrollSyncLocked: boolean
  focusToken: number
  quoteText?: string
}): ActiveSentenceLink {
  const { target, viewMode, scrollSyncLocked, focusToken, quoteText } = options
  const suppressRightOverlay = viewMode === 'dual' && !scrollSyncLocked
  const origin: 'left' | 'right' = viewMode === 'translation' ? 'right' : 'left'
  return {
    pageNumber: target.pageNumber,
    sentenceIds: [...target.sentenceIds],
    blockKeys: [...target.blockKeys],
    sourceRects: target.sourceRects.map(r => ({ ...r })),
    sentenceRects: target.sentenceRects.map(r => ({ ...r })),
    selectedText: quoteText?.trim() || target.quoteText,
    origin,
    suppressLeftOverlay: false,
    suppressRightOverlay,
    interaction: 'programmatic',
    committed: true,
    focusToken
  }
}

export interface ExecuteCitationFocusOptions {
  citation: AiMessageCitation
  matchedQuoteText?: string
  getDocumentId(): string | null
  getViewMode(): SplitPaneViewMode
  getScrollSyncLocked(): boolean
  getLayouts(): ReadonlyMap<number, PageLayoutResult>
  getScrollElements(): { pdf: HTMLElement | null; translation: HTMLElement | null }
  analyzePage(pageNumber: number): Promise<PageLayoutResult | null>
  applyAnalyzedLayout(pageNumber: number, layout: PageLayoutResult): void
  navigateLeftToPage(pageNumber: number): void
  getScale?(): number
  setScale?(scale: number, options?: { skipAnchor?: boolean }): void
  onBeforeLeftScroll?(): void
  onSuppressDualSync?(durationMs?: number): void
  nextFocusToken(): number
  onSetActiveLink(link: ActiveSentenceLink): void
  isStale(): boolean
}

/**
 * 跨栏/跨页执行 AI 引文或引用标识定位：
 * 1. 确保目标页已解析并解析出最精确句段坐标；
 * 2. 严格按三态规则（双栏锁定 -> 原文+译文；双栏未锁 -> 仅原文；单栏 -> 当前模式）导航并框选；
 * 3. 等待目标高亮 DOM 挂载完成后居中（并在用户手动滚动时立即让步退出）。
 */
export async function executeCitationFocus(options: ExecuteCitationFocusOptions): Promise<void> {
  const {
    citation,
    matchedQuoteText,
    getDocumentId,
    getViewMode,
    getScrollSyncLocked,
    getLayouts,
    getScrollElements,
    analyzePage,
    applyAnalyzedLayout,
    navigateLeftToPage,
    getScale,
    setScale,
    onBeforeLeftScroll,
    onSuppressDualSync,
    nextFocusToken,
    onSetActiveLink,
    isStale
  } = options

  if (isStale() || getDocumentId() !== citation.documentId) return
  const targetPage = Math.max(1, citation.pageNumber)

  let layout = getLayouts().get(targetPage) ?? null
  if (!layout) {
    const analyzed = await analyzePage(targetPage).catch(() => null)
    if (isStale() || getDocumentId() !== citation.documentId) return
    if (analyzed) {
      applyAnalyzedLayout(targetPage, analyzed)
      layout = analyzed
    }
  }

  if (isStale() || getDocumentId() !== citation.documentId) return
  const target = resolveCitationFocusTarget(citation, layout, matchedQuoteText)
  const viewMode = getViewMode()
  const scrollSyncLocked = getScrollSyncLocked()
  const link = buildCitationActiveLink({
    target,
    viewMode,
    scrollSyncLocked,
    focusToken: nextFocusToken(),
    quoteText: matchedQuoteText
  })

  const resolvedPanes = resolvePanesToCenter({
    viewMode,
    scrollSyncLocked,
    origin: link.origin
  })
  const centerLeft = resolvedPanes.centerLeft
  const centerRight = resolvedPanes.centerRight && !link.suppressRightOverlay
  const scrolls = getScrollElements()

  if (viewMode === 'dual' && scrollSyncLocked) {
    onSuppressDualSync?.(1000)
  }

  let jumpedLeft = false
  if (centerLeft) {
    const pageEl = scrolls.pdf?.querySelector<HTMLElement>(`.pdf-page[data-page-number="${target.pageNumber}"]`)
    const rendered = pageEl?.dataset.rendered === 'true'
    const hasSpans = Boolean(pageEl?.querySelector('.pdf-page-text-layer span'))
    if (!rendered || !hasSpans) {
      jumpedLeft = true
      navigateLeftToPage(target.pageNumber)
    }
  } else if (viewMode === 'translation') {
    // 纯译文模式下同步工具栏页码指示
    navigateLeftToPage(target.pageNumber)
  }

  let jumpedRight = false
  if (centerRight && scrolls.translation) {
    const transPageEl = scrolls.translation.querySelector<HTMLElement>(
      `.translation-page[data-page-number="${target.pageNumber}"]`
    )
    const mountedSentences = transPageEl?.querySelector(
      '.translation-overlay-sentence, .translation-mirror-sentence'
    )
    if (transPageEl && !mountedSentences) {
      jumpedRight = true
      transPageEl.scrollIntoView({ block: 'start', behavior: 'auto' })
    }
  }

  onSetActiveLink(link)

  await new Promise<void>(resolve => {
    let manualAborted = false
    let finished = false
    let timerId: number | null = null
    let rafId: number | null = null
    let cancelFocus: (() => void) | null = null

    const markManualAbort = (): void => {
      manualAborted = true
      cancelFocus?.()
      cancelFocus = null
      cleanup()
      resolve()
    }

    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === 'PageUp' ||
        event.key === 'PageDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        markManualAbort()
      }
    }

    const cleanup = (): void => {
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
      }
      window.removeEventListener('wheel', markManualAbort, true)
      window.removeEventListener('touchstart', markManualAbort, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }

    window.addEventListener('wheel', markManualAbort, { capture: true, passive: true })
    window.addEventListener('touchstart', markManualAbort, { capture: true, passive: true })
    window.addEventListener('keydown', onKeyDown, true)

    const runAttempt = (attempt: number): void => {
      if (finished) return
      if (manualAborted || isStale() || getDocumentId() !== citation.documentId) {
        finished = true
        cleanup()
        resolve()
        return
      }

      const liveScrolls = getScrollElements()
      const liveViewMode = getViewMode()
      const liveLocked = getScrollSyncLocked()
      const ready = isCenterTargetDomReady({
        activeLink: link,
        viewMode: liveViewMode,
        scrollSyncLocked: liveLocked,
        pdfScrollEl: liveScrolls.pdf,
        translationScrollEl: liveScrolls.translation
      })

      const rightHasTranslatedActive = Boolean(
        liveScrolls.translation?.querySelector(
          `.translation-page[data-page-number="${target.pageNumber}"] .translation-overlay-sentence.is-active`
        )
      )
      const waitOneTickForCrossPageTranslation =
        jumpedRight && ready && !rightHasTranslatedActive && attempt < 2

      if ((ready && !waitOneTickForCrossPageTranslation) || attempt >= 18) {
        cleanup()
        const settleDone = (): void => {
          if (finished) return
          finished = true
          cancelFocus = null
          resolve()
        }
        cancelFocus = scheduleFocusAndCenterActiveSentence(
          {
            activeLink: link,
            viewMode: liveViewMode,
            scrollSyncLocked: liveLocked,
            pdfScrollEl: liveScrolls.pdf,
            translationScrollEl: liveScrolls.translation,
            layouts: getLayouts(),
            getScale,
            setScale,
            onBeforeLeftScroll,
            onSuppressDualSync
          },
          { onDone: settleDone }
        )
        return
      }

      timerId = window.setTimeout(
        () => {
          timerId = null
          runAttempt(attempt + 1)
        },
        jumpedLeft || jumpedRight ? 65 : 40
      )
    }

    rafId = window.requestAnimationFrame(() => {
      rafId = null
      runAttempt(0)
    })
  })
}
