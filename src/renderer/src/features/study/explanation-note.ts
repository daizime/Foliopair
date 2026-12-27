import type { AnnotationPage, AnnotationRect, AnnotationRecord, CreateAnnotationInput } from '../../../../shared/contracts'
import type { PageLayoutResult } from '../reader/layout-analysis'
import { hitTestPageSentence, matchSelectionRegionsToSentences } from '../translation/sentence-alignment'

interface ExplanationSource {
  paneId: string
  documentId: string
  pageNumber: number
  quoteText: string
  sourceRects: readonly AnnotationRect[]
  sentenceIds: readonly string[]
  additionalPages?: AnnotationPage[]
}

/** 解析卡片和定位信息一起保存，用户继续选择时不借用后续选区。 */
export function captureExplanation(
  selection: ExplanationSource,
  editing?: Pick<AnnotationRecord, 'documentId' | 'pageNumber' | 'quoteText' | 'rects' | 'sentenceIds' | 'additionalPages'> | null
) {
  // 点中后续页的高亮时，渲染层只持有这一页的投影。解读笔记应锚定整条批注。
  if (editing?.additionalPages?.length && editing.documentId === selection.documentId &&
      editing.quoteText === selection.quoteText &&
      (editing.pageNumber === selection.pageNumber || editing.additionalPages.some(p => p.pageNumber === selection.pageNumber))) {
    selection = { ...selection, pageNumber: editing.pageNumber, sourceRects: editing.rects,
      sentenceIds: editing.sentenceIds, additionalPages: editing.additionalPages }
  }
  return {
    paneId: selection.paneId,
    documentId: selection.documentId,
    pageNumber: selection.pageNumber,
    quoteText: selection.quoteText,
    ...(selection.additionalPages?.length ? { additionalPages: selection.additionalPages.map(page => ({
      pageNumber: page.pageNumber,
      sentenceIds: [...page.sentenceIds],
      rects: page.rects.map(rect => ({ ...rect }))
    })) } : {}),
    rects: selection.sourceRects.map(({ x, y, width, height }) => ({ x, y, width, height })),
    sentenceIds: [...selection.sentenceIds]
  }
}

export type ExplanationAnchor = ReturnType<typeof captureExplanation>

export function buildExplanationNote(
  anchor: ExplanationAnchor,
  answer: string,
  pane: { documentId: string; getLayouts(): ReadonlyMap<number, PageLayoutResult> } | null
): CreateAnnotationInput {
  const { documentId, pageNumber, quoteText, rects } = anchor
  let sentenceIds = anchor.sentenceIds
  const layouts = pane?.documentId === documentId ? pane.getLayouts() : undefined
  const page = layouts?.get(pageNumber)
  if (!sentenceIds.length && rects.length && page && layouts) {
    const match = matchSelectionRegionsToSentences(layouts, rects.map(rect => ({ pageNumber, rect })), quoteText)
    if (match?.sentenceIds.length) sentenceIds = match.sentenceIds
    else {
      const { x, y, width, height } = rects[0]
      const hit = hitTestPageSentence(page, { x: x + width / 2, y: y + height / 2 }, 18)
      if (hit) sentenceIds = [hit.sentence.id]
    }
  }
  const regions = rects.length ? rects : page?.sentences
    .filter(sentence => sentenceIds.includes(sentence.id))
    .flatMap(sentence => sentence.rects)
  if (!regions?.length) throw new Error('无法定位原选区，请重新选择后再保存。')
  return { documentId, pageNumber, color: 'blue', quoteText, note: answer, rects: regions, sentenceIds,
    additionalPages: anchor.additionalPages }
}
