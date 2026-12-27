import type { AiChatMessageRecord, AnnotationRecord, DocumentRecord } from '../../../../shared/contracts'
import { defaultDimensions, type Evidence, type ResearchBook } from '../../../../shared/research'
import { collectPageText, type SearchDocumentLike } from '../reader/pdf-search'

export type ResearchSeed =
  | { kind: 'annotation'; annotation: AnnotationRecord }
  | { kind: 'ai'; message: AiChatMessageRecord }

export type Entry = { documentId: string; card: Evidence }

export function newBook(activeId?: string): ResearchBook {
  return {
    id: crypto.randomUUID(), revision: 0, title: '新研究主题', question: '', notes: '', draft: '',
    dimensions: [...defaultDimensions], sources: activeId ? [{ documentId: activeId, cards: [] }] : []
  }
}

export function newEntry(documentId: string, dimension: string, page = 1): Entry {
  return { documentId, card: {
    id: crypto.randomUUID(), dimension, page, endPage: page, claim: '', quote: '',
    source: 'manual', verdict: 'pending', comment: ''
  } }
}

/** 没有框选范围的 AI 笔记缺少可靠的原文摘录，不把模型文字预填为原文。 */
export function fromAnnotation(item: AnnotationRecord, dimension: string): Entry {
  const entry = newEntry(item.documentId, dimension, item.pageNumber)
  const pages = [item.pageNumber, ...(item.additionalPages ?? []).map(p => p.pageNumber)]
  return { documentId: item.documentId, card: {
    ...entry.card, source: 'annotation', page: Math.min(...pages), endPage: Math.max(...pages),
    quote: item.rects.length ? item.quoteText : '',
    claim: item.note || item.quoteText
  } }
}

export function fromAnswer(message: AiChatMessageRecord, claim: string, dimension: string, index: number): Entry {
  const citation = message.citations?.[index]
  if (message.role !== 'assistant' || !citation) throw new Error('此回答缺少对应的引用。')
  const entry = newEntry(citation.documentId, dimension, citation.pageNumber)
  return { ...entry, card: { ...entry.card, source: 'ai', claim, quote: citation.quoteText } }
}

// 修改页码、原文或陈述后，需要重新判断证据是否支持新的陈述。
export function reviseCard(card: Evidence, patch: Partial<Omit<Evidence, 'id' | 'source'>>): Evidence {
  const next = { ...card, ...patch }
  if (card.claim !== next.claim || card.quote !== next.quote || card.page !== next.page || card.endPage !== next.endPage) {
    next.verdict = 'pending'
  }
  return next
}

export function saveEntry(book: ResearchBook, { documentId, card }: Entry): ResearchBook {
  const existing = book.sources.find(s => s.documentId === documentId)
  const cards = existing?.cards ?? []
  if (!existing && book.sources.length >= 50) throw new Error('一个主题最多可选 50 篇，请新建主题。')
  if (cards.length >= 300 && !cards.some(c => c.id === card.id)) throw new Error('单篇证据已达到 300 条上限。')
  const replacement = { documentId, cards: cards.some(c => c.id === card.id)
    ? cards.map(c => c.id === card.id ? card : c)
    : [...cards, card] }
  return { ...book, sources: existing
    ? book.sources.map(s => s === existing ? replacement : s)
    : [...book.sources, replacement] }
}

export function validateEntry({ documentId, card }: Entry, document?: DocumentRecord): string {
  if (!document || document.isTemporary || document.id !== documentId) return '请先将文献正式入库，或从回收站恢复。'
  if (!document.pageCount) return '请先打开文献，等待页数加载完成。'
  if (!Number.isInteger(card.page) || !Number.isInteger(card.endPage) || card.page < 1 ||
    card.endPage < card.page || card.endPage > document.pageCount || card.endPage - card.page >= 64) {
    return '请核对起止页，单条证据最多跨 64 页。'
  }
  if (!card.claim.trim() || card.claim.length > 12000) return '请填写 1 至 12000 字的陈述。'
  if (card.quote.length > 64000) return '请将摘录分为多条，每条最多 64000 字。'
  if (card.verdict === 'verified' && !card.quote.trim()) return '已核验的陈述需要附上原文摘录。'
  return ''
}

/** 只读明确选中的页。不保留 PDF.js 实例或将页面全文写入数据库。 */
export async function readExcerptPages(pdf: SearchDocumentLike, start: number, end: number, signal: AbortSignal) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > pdf.numPages || end - start >= 64) {
    throw new Error('请先核对 PDF 页码。')
  }
  const result: string[] = []
  let length = 0
  for (let n = start; n <= end; n++) {
    signal.throwIfAborted()
    const page = await pdf.getPage(n)
    try {
      signal.throwIfAborted()
      const text = collectPageText(await page.getTextContent({ includeMarkedContent: true }))
      length += text.length
      if (length > 2_000_000) throw new Error('文本过长，请缩小页码范围。')
      result.push(text)
    } finally {
      page.cleanup?.()
    }
  }
  signal.throwIfAborted()
  return result.join('\n')
}
