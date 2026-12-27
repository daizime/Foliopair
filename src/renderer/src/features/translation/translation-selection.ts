import type { AnnotationPage, TranslatedBlockRecord } from '../../../../shared/contracts'
import type { InlineFormulaSpan, PageLayoutResult } from '../reader/layout-analysis'
import { cleanSelectedQuoteText } from '../reader/pdf-geometry'
import { splitTextWithInlineFormulas, type TargetSentenceSelection } from './sentence-alignment'

/** 译文页的缩放动画只做平移和缩放。DOM 视口矩形已包含动画变换，写入 SVG 前需逆变换。 */
export function toTranslationSvgRect(
  rect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
  matrix: Pick<DOMMatrixReadOnly, 'a' | 'd' | 'e' | 'f'>
) {
  return {
    x: (rect.left - matrix.e) / matrix.a,
    y: (rect.top - matrix.f) / matrix.d,
    width: rect.width / matrix.a,
    height: rect.height / matrix.d
  }
}

export function isCurrentTranslationDraft(
  original: TranslatedBlockRecord,
  current: TranslatedBlockRecord | undefined
): boolean {
  return current !== undefined && current.blockId === original.blockId &&
    current.providerSignature === original.providerSignature && current.sourceHash === original.sourceHash &&
    current.translatedText === original.translatedText
}

export function translatedSentenceQuote(text: string, formulas?: readonly InlineFormulaSpan[]): string | undefined {
  const parts = splitTextWithInlineFormulas(text, formulas)
  return cleanSelectedQuoteText(parts.map(part =>
    part.kind === 'formula' ? part.formula.fallbackText : part.text
  ).join('')) ?? undefined
}

// Range.toString() 会丢掉行内公式图片。逐节点取交集，保留首尾文本偏移和图片原位的替代文字。
function selectedTextInNode(node: Node, range: Range): string {
  if (!range.intersectsNode(node)) return ''
  if (node.nodeName === '#text') {
    const from = range.startContainer === node ? range.startOffset : 0
    const to = range.endContainer === node ? range.endOffset : undefined
    return (node.textContent ?? '').slice(from, to)
  }
  if (node.nodeName === 'IMG') return (node as HTMLImageElement).alt
  let text = ''
  for (const child of node.childNodes) text += selectedTextInNode(child, range)
  return text
}

export function collectSelectedTranslatedSentences(
  scrollRoot: HTMLElement,
  selection: Selection | null,
  layouts: ReadonlyMap<number, PageLayoutResult>
): TargetSentenceSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  if (!scrollRoot.contains(selection.anchorNode) && !scrollRoot.contains(selection.focusNode)) return null

  const range = selection.getRangeAt(0)
  const spans = scrollRoot.querySelectorAll<HTMLElement>('.translation-overlay-sentence[data-source-sentence-ids]')
  const parts = new Map<number, {
    sentences: Set<string>
    blocks: Set<string>
    previousBlock?: string
    quote: string
  }>()
  for (const span of spans) {
    if (!span.isConnected || !span.childNodes.length) continue
    const text = selectedTextInNode(span, range)
    if (!text.trim()) continue
    const page = span.closest<HTMLElement>('.translation-page[data-page-number]')
    const pageNumber = Number(page?.dataset.pageNumber)
    if (!Number.isInteger(pageNumber)) continue
    // DOM 顺序即文档顺序，反向拖选也按页保留各自的句子和公式。
    let part = parts.get(pageNumber)
    if (!part) {
      part = { sentences: new Set(), blocks: new Set(), quote: '' }
      parts.set(pageNumber, part)
    }
    const blockKey = span.dataset.blockKey
    if (part.previousBlock && part.previousBlock !== blockKey) part.quote += ' '
    part.quote += text
    part.previousBlock = blockKey
    if (blockKey) part.blocks.add(blockKey)
    for (const id of (span.dataset.sourceSentenceIds ?? '').split(',')) {
      if (id) part.sentences.add(id)
    }
  }

  const pages: AnnotationPage[] = []
  const quotes: string[] = []
  for (const [pageNumber, part] of parts) {
    const layout = layouts.get(pageNumber)
    if (!layout || !part.sentences.size) return null
    const rects = layout.sentences.filter(sentence => part.sentences.has(sentence.id)).flatMap(s => s.rects)
    if (!rects.length) return null
    pages.push({ pageNumber, sentenceIds: [...part.sentences], rects })
    quotes.push(part.quote)
  }
  const [first, ...additionalPages] = pages
  const selectedText = cleanSelectedQuoteText(quotes.join('\n'), additionalPages.length ? 64001 : 4001)
  if (!first || !selectedText) return null
  return {
    pageNumber: first.pageNumber,
    sentenceIds: first.sentenceIds,
    blockKeys: [...parts.get(first.pageNumber)!.blocks],
    sourceRects: first.rects,
    ...(additionalPages.length ? { additionalPages } : {}),
    selectedText,
    toggleIfSame: false
  }
}
