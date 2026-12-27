import type { AnnotationPage, TranslatedBlockRecord, TranslationBlockInput } from '../../../../shared/contracts'
import { matchesFormulaPlaceholders } from '../../../../shared/formula-placeholders'
import {
  computeStableTranslationBlockKey,
  hashTranslationBlockSource,
  type PageLayoutResult
} from '../reader/layout-analysis'
import {
  cleanSelectedQuoteText,
  samePageRects,
  type LeftSourceHoverEvent,
  type LeftSourceInteractEvent,
  type PageRect,
  type PdfSelectionRegion
} from '../reader/pdf-geometry'
import {
  getBlockTranslationSourceText,
  hitTestPageSentence,
  isTranslatableBlock,
  matchSelectionRegionsToSentences,
  type TargetSentenceHover,
  type TargetSentenceSelection
} from './sentence-alignment'

export interface ActiveSentenceLink {
  pageNumber: number
  sentenceIds: string[]
  blockKeys: string[]
  sourceRects: PageRect[]
  additionalPages?: AnnotationPage[]
  sentenceRects?: PageRect[]
  selectedText?: string
  origin: 'left' | 'right'
  suppressLeftOverlay: boolean
  suppressRightOverlay?: boolean
  interaction?: 'click' | 'selection' | 'programmatic'
  committed?: boolean
  focusToken?: number
}

export interface HoveredSentenceLink {
  pageNumber: number
  sentenceIds: string[]
  sourceRects: PageRect[]
  origin: 'left' | 'right'
}

export type SentenceLinkStep =
  | { kind: 'noop' }
  | { kind: 'clear' }
  | { kind: 'unchanged'; fromSelection: boolean }
  | { kind: 'set'; link: ActiveSentenceLink }

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx])
}

function sameAdditionalPages(a: readonly AnnotationPage[] = [], b: readonly AnnotationPage[] = []): boolean {
  return a.length === b.length && a.every((page, i) =>
    page.pageNumber === b[i].pageNumber &&
    sameStringList(page.sentenceIds, b[i].sentenceIds) &&
    samePageRects(page.rects, b[i].rects)
  )
}

export function sameHoveredSentenceLink(a: HoveredSentenceLink | null, b: HoveredSentenceLink | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.pageNumber !== b.pageNumber || a.origin !== b.origin) return false
  if (!sameStringList(a.sentenceIds, b.sentenceIds)) return false
  if (a.sentenceIds.length === 0) {
    return samePageRects(a.sourceRects, b.sourceRects)
  }
  return true
}

export function isSamePageLayout(existing: PageLayoutResult | undefined, next: PageLayoutResult): boolean {
  return Boolean(
    existing &&
      existing.hasText === next.hasText &&
      existing.blocks.length === next.blocks.length &&
      existing.sentences.length === next.sentences.length &&
      existing.filteredItems.length === next.filteredItems.length &&
      existing.sentences[0]?.id === next.sentences[0]?.id &&
      existing.sentences[existing.sentences.length - 1]?.id === next.sentences[next.sentences.length - 1]?.id
  )
}

export function mergePageTranslationRecords(
  prev: Map<number, Map<string, TranslatedBlockRecord>>,
  pageNumber: number,
  items: readonly TranslatedBlockRecord[]
): Map<number, Map<string, TranslatedBlockRecord>> {
  const next = new Map(prev)
  const pageMap = new Map(next.get(pageNumber) ?? [])
  for (const row of items) {
    pageMap.set(row.blockId, row)
  }
  next.set(pageNumber, pageMap)
  return next
}

export function buildPageTranslationInputs(layout: PageLayoutResult | undefined): TranslationBlockInput[] {
  if (!layout || !layout.hasText) return []
  const blocks: TranslationBlockInput[] = []
  for (const block of layout.blocks) {
    if (!isTranslatableBlock(block)) continue
    const sourceText = getBlockTranslationSourceText(block)
    if (!sourceText) continue
    blocks.push({
      blockId: computeStableTranslationBlockKey(block),
      kind: block.kind,
      sourceText,
      sourceHash: hashTranslationBlockSource(sourceText)
    })
  }
  return blocks
}

export function isUsableTranslation(
  record: TranslatedBlockRecord | undefined, sourceHash: string, sourceText: string
): record is TranslatedBlockRecord {
  return Boolean(record && record.sourceHash === sourceHash && record.translatedText.trim() &&
    matchesFormulaPlaceholders(sourceText, record.translatedText))
}

export function buildSingleBlockTranslationInput(
  layout: PageLayoutResult | undefined,
  blockKey: string
): TranslationBlockInput | null {
  if (!layout) return null
  const targetBlock = layout.blocks.find(
    block => isTranslatableBlock(block) && computeStableTranslationBlockKey(block) === blockKey
  )
  if (!targetBlock || !isTranslatableBlock(targetBlock)) return null
  const sourceText = getBlockTranslationSourceText(targetBlock)
  if (!sourceText) return null
  return {
    blockId: blockKey,
    kind: targetBlock.kind,
    sourceText,
    sourceHash: hashTranslationBlockSource(sourceText)
  }
}

/** 解析原文侧鼠标悬浮点命中的句子悬停联动信息。 */
export function resolveLeftSourceHover(
  event: LeftSourceHoverEvent | null,
  layouts: ReadonlyMap<number, PageLayoutResult>
): HoveredSentenceLink | null {
  if (!event) return null
  const hit = hitTestPageSentence(layouts.get(event.pageNumber), event.pdfPoint)
  if (!hit) return null
  const rects = hit.sentence.rects.length > 0 ? [...hit.sentence.rects] : [hit.block.bounds]
  return {
    pageNumber: event.pageNumber,
    sentenceIds: [hit.sentence.id],
    sourceRects: rects,
    origin: 'left'
  }
}

/** 解析译文侧鼠标悬浮热区发出的句子悬停联动信息。 */
export function resolveRightSentenceHover(hover: TargetSentenceHover | null): HoveredSentenceLink | null {
  if (!hover || hover.sentenceIds.length === 0) return null
  return {
    pageNumber: hover.pageNumber,
    sentenceIds: [...hover.sentenceIds],
    sourceRects: [...hover.sourceRects],
    origin: 'right'
  }
}

/** 过滤已处于点击框选状态的句子，避免原文侧悬停底色与框选底色在同一句上双重叠加。 */
export function computeVisibleHoveredSourceSentence(
  hoveredLink: HoveredSentenceLink | null,
  activeLink: ActiveSentenceLink | null,
  layouts?: ReadonlyMap<number, PageLayoutResult>
): { pageNumber: number; rects: PageRect[] } | null {
  if (!hoveredLink) return null
  const activeSet =
    activeLink &&
    !activeLink.suppressLeftOverlay &&
    activeLink.pageNumber === hoveredLink.pageNumber &&
    activeLink.sentenceIds.length > 0
      ? new Set(activeLink.sentenceIds)
      : null

  if (!activeSet) {
    return hoveredLink.sourceRects.length > 0
      ? { pageNumber: hoveredLink.pageNumber, rects: [...hoveredLink.sourceRects] }
      : null
  }

  const remainingIds = hoveredLink.sentenceIds.filter(id => !activeSet.has(id))
  if (remainingIds.length === 0) return null
  if (remainingIds.length === hoveredLink.sentenceIds.length) {
    return hoveredLink.sourceRects.length > 0
      ? { pageNumber: hoveredLink.pageNumber, rects: [...hoveredLink.sourceRects] }
      : null
  }

  const layout = layouts?.get(hoveredLink.pageNumber)
  if (layout) {
    const remainingSet = new Set(remainingIds)
    const rects = layout.sentences.filter(s => remainingSet.has(s.id)).flatMap(s => s.rects)
    if (rects.length > 0) {
      return { pageNumber: hoveredLink.pageNumber, rects }
    }
  }

  return hoveredLink.sourceRects.length > 0
    ? { pageNumber: hoveredLink.pageNumber, rects: [...hoveredLink.sourceRects] }
    : null
}

/** 页面按挂载顺序上报。始终以文档顺序的首个有效页居中，即使其布局分析尚未完成。 */
function groupSelectionRegions(regions: readonly PdfSelectionRegion[]): [number, PdfSelectionRegion[]][] {
  const byPage = new Map<number, PdfSelectionRegion[]>()
  for (const region of regions) {
    const { pageNumber, rect: { x, y, width, height } } = region
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) continue
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue
    const page = byPage.get(pageNumber)
    if (!page) byPage.set(pageNumber, [region])
    else if (page.length <= 200) page.push(region)
  }
  // 第 65 页仅用于提示选区超过 64 页，避免直接截断后写入不完整的批注。
  return [...byPage].sort(([a], [b]) => a - b).slice(0, 65)
}

export function reduceLeftSourceInteract(
  prev: ActiveSentenceLink | null,
  event: LeftSourceInteractEvent,
  layouts: ReadonlyMap<number, PageLayoutResult>,
  nextFocusToken?: () => number
): SentenceLinkStep {
  if (event.type === 'clear') {
    return { kind: 'clear' }
  }
  if (event.type === 'point') {
    const hit = hitTestPageSentence(layouts.get(event.pageNumber), event.pdfPoint)
    if (!hit) {
      return { kind: 'clear' }
    }
    const nextIds = [hit.sentence.id]
    const nextBlocks = [hit.blockKey]
    const nextRects = hit.sentence.rects.length > 0 ? hit.sentence.rects : [hit.block.bounds]
    if (
      prev &&
      prev.origin === 'left' &&
      !prev.suppressLeftOverlay &&
      !prev.additionalPages?.length &&
      prev.pageNumber === event.pageNumber &&
      sameStringList(prev.sentenceIds, nextIds)
    ) {
      return { kind: 'clear' }
    }
    return {
      kind: 'set',
      link: {
        pageNumber: event.pageNumber,
        sentenceIds: nextIds,
        blockKeys: nextBlocks,
        sourceRects: nextRects,
        sentenceRects: nextRects,
        origin: 'left',
        suppressLeftOverlay: false,
        interaction: 'click',
        committed: true,
        focusToken: nextFocusToken?.()
      }
    }
  }
  const commit = event.commit ?? true
  const [first, ...rest] = groupSelectionRegions(event.regions)
  if (!first) return { kind: 'noop' }
  const [targetPageNumber, firstRegions] = first
  // 多取一字符，交由批注入口提示超长摘录需分段。
  const cleanedQuote = cleanSelectedQuoteText(event.selectedText, rest.length ? 64001 : 4001) ?? undefined
  // 跨页全文不能用作某一页内的短句消歧提示，保留精确框并逐页独立匹配。
  const matched = matchSelectionRegionsToSentences(layouts, firstRegions, rest.length ? undefined : event.selectedText)
  if (!matched && !cleanedQuote) return { kind: 'noop' }
  const additionalPages = rest.map(([pageNumber, regions]) => ({
    pageNumber,
    rects: regions.map(region => region.rect),
    sentenceIds: matchSelectionRegionsToSentences(layouts, regions)?.sentenceIds.slice(0, 201) ?? []
  }))
  const nextSentenceIds = matched?.sentenceIds.slice(0, 201) ?? []
  const nextBlockKeys = matched?.blockKeys ?? []
  const nextRects = firstRegions.map(region => region.rect)
  const nextSentenceRects = matched?.sentenceRects ?? []
  const nextSuppressLeftOverlay = nextSentenceRects.length === 0

  const sameAsPrev = Boolean(
    prev &&
      prev.origin === 'left' &&
      prev.suppressLeftOverlay === nextSuppressLeftOverlay &&
      prev.pageNumber === targetPageNumber &&
      sameStringList(prev.sentenceIds, nextSentenceIds) &&
      prev.selectedText === cleanedQuote &&
      samePageRects(prev.sourceRects, nextRects) &&
      sameAdditionalPages(prev.additionalPages, additionalPages) &&
      samePageRects(prev.sentenceRects ?? [], nextSentenceRects)
  )
  if (sameAsPrev && (!commit || prev?.committed === true)) {
    return { kind: 'unchanged', fromSelection: true }
  }
  return {
    kind: 'set',
    link: {
      pageNumber: targetPageNumber,
      sentenceIds: nextSentenceIds,
      blockKeys: nextBlockKeys,
      sourceRects: nextRects,
      ...(additionalPages.length ? { additionalPages } : {}),
      sentenceRects: nextSentenceRects,
      selectedText: cleanedQuote,
      origin: 'left',
      suppressLeftOverlay: nextSuppressLeftOverlay,
      interaction: 'selection',
      committed: commit,
      focusToken: commit ? nextFocusToken?.() : prev?.focusToken
    }
  }
}

export function reduceRightSentenceSelect(
  prev: ActiveSentenceLink | null,
  selection: TargetSentenceSelection | null,
  nextFocusToken?: () => number
): SentenceLinkStep {
  if (!selection) {
    return { kind: 'clear' }
  }
  if (
    selection.toggleIfSame &&
    prev &&
    !prev.suppressLeftOverlay &&
    prev.pageNumber === selection.pageNumber &&
    sameAdditionalPages(prev.additionalPages, selection.additionalPages) &&
    sameStringList(prev.sentenceIds, selection.sentenceIds)
  ) {
    return { kind: 'clear' }
  }
  const interaction: 'click' | 'selection' = selection.interaction ?? (selection.toggleIfSame ? 'click' : 'selection')
  const commit = selection.commit ?? true
  const sameAsPrev = Boolean(
    !selection.toggleIfSame &&
      prev &&
      prev.origin === 'right' &&
      !prev.suppressLeftOverlay &&
      prev.pageNumber === selection.pageNumber &&
      prev.selectedText === selection.selectedText &&
      sameAdditionalPages(prev.additionalPages, selection.additionalPages) &&
      samePageRects(prev.sourceRects, selection.sourceRects) &&
      sameStringList(prev.sentenceIds, selection.sentenceIds)
  )
  if (sameAsPrev && (!commit || prev?.committed === true)) {
    return { kind: 'unchanged', fromSelection: true }
  }
  return {
    kind: 'set',
    link: {
      pageNumber: selection.pageNumber,
      sentenceIds: selection.sentenceIds,
      blockKeys: selection.blockKeys,
      sourceRects: selection.sourceRects,
      ...(selection.additionalPages?.length ? { additionalPages: selection.additionalPages } : {}),
      sentenceRects: selection.sourceRects,
      ...(selection.selectedText ? { selectedText: selection.selectedText } : {}),
      origin: 'right',
      suppressLeftOverlay: false,
      interaction,
      committed: commit,
      focusToken: commit ? nextFocusToken?.() : prev?.focusToken
    }
  }
}
