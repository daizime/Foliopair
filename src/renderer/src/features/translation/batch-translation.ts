import { TranslationPageError } from '../../../../shared/translation-failure'

export interface BatchReferenceBlock {
  kind: string
  text: string
}

export interface BatchPageFailure {
  skipReferences: boolean
  message: string
}

export type FailedPages = Readonly<Record<number, BatchPageFailure>>
export type FailedDocuments = Readonly<Record<string, FailedPages>>

/** 仅记录本次会话实际失败的页。取消、尚未尝试的页、已命中缓存的成功页均不进入队列。 */
export function updateFailedPages(
  previous: FailedDocuments, documentId: string, page: number, failure: BatchPageFailure | null
): FailedDocuments {
  const current = previous[documentId]
  if (!failure && !current?.[page]) return previous
  const pages = { ...current }
  if (failure) pages[page] = failure
  else delete pages[page]
  const next = { ...previous }
  if (Object.keys(pages).length) next[documentId] = pages
  else delete next[documentId]
  return next
}

export function canContinueAfterPageFailure(error: unknown): boolean {
  // 只跳过明确的单页内容错误。网络、额度、鉴权及未知错误均停止，等待用户决定。
  return error instanceof TranslationPageError && error.code === 'INVALID_CONTENT'
}

/**
 * 解析批量翻译页码范围（例如 "1-5, 8"）；为空时回退为 fallbackStart..totalPages。
 */
export function parseBatchPageRange(raw: string, totalPages: number, fallbackStart = 1): number[] {
  const maxPage = Math.max(0, Math.trunc(totalPages))
  if (maxPage <= 0) return []
  const clampedStart = Math.max(1, Math.min(Math.trunc(fallbackStart) || 1, maxPage))
  const trimmed = raw.trim()
  if (!trimmed) {
    const pages: number[] = []
    for (let p = clampedStart; p <= maxPage; p += 1) pages.push(p)
    return pages
  }

  const picked = new Set<number>()
  for (const part of trimmed.split(/[,，\s]+/)) {
    const token = part.trim()
    if (!token) continue
    const rangeMatch = /^(\d{1,5})\s*[-~至到]\s*(\d{1,5})$/.exec(token)
    if (rangeMatch) {
      const a = Math.max(1, Math.min(maxPage, Number.parseInt(rangeMatch[1], 10)))
      const b = Math.max(1, Math.min(maxPage, Number.parseInt(rangeMatch[2], 10)))
      const lo = Math.min(a, b)
      const hi = Math.max(a, b)
      for (let p = lo; p <= hi; p += 1) picked.add(p)
      continue
    }
    const singleMatch = /^(\d{1,5})$/.exec(token)
    if (singleMatch) {
      const num = Number.parseInt(singleMatch[1], 10)
      if (num >= 1 && num <= maxPage) picked.add(num)
    }
  }

  return Array.from(picked).sort((a, b) => a - b)
}

const REFERENCES_HEADING_RE =
  /^(?:(?:\d{1,2}(?:\.\d{1,2})?|[ivxlcdm]{1,6})\s*[.)、]?\s*)?(?:references|bibliography|works\s+cited|literature\s+cited|cited\s+literature|参考文献|引用文献)\s*[:：.]?$/i

/**
 * 在一页的文本块中识别独立的“参考文献 (References)”章节标题所在索引，未命中返回 -1。
 */
export function findReferencesHeadingBlockIndex(blocks: readonly BatchReferenceBlock[]): number {
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    const clean = block.text.replace(/\s+/g, ' ').trim()
    if (!clean || clean.length > 64) continue
    if (block.kind === 'heading' || clean.length <= 36) {
      if (REFERENCES_HEADING_RE.test(clean)) {
        return i
      }
    }
  }
  return -1
}
