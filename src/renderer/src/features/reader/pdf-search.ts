export interface TextSpan {
  divIndex: number
  startOffset: number
  endOffset: number
}

export interface PageTextIndex {
  text: string
  spans: TextSpan[]
}

export interface SearchMatch {
  id: string
  pageNumber: number
  matchIndexOnPage: number
  startOffset: number
  endOffset: number
}

export interface SearchOptions {
  caseSensitive: boolean
}

export interface TextRangeSegment {
  divIndex: number
  localStart: number
  localEnd: number
}

export interface SearchDocumentLike {
  numPages: number
  getPage(pageNumber: number): Promise<{
    getTextContent(params?: { includeMarkedContent?: boolean }): Promise<{ items: ReadonlyArray<unknown> }>
  }>
}

function isTextContentItem(item: unknown): item is { str: string; hasEOL?: boolean } {
  return item !== null && typeof item === 'object' && 'str' in item && typeof item.str === 'string'
}

/**
 * 将 PDF.js 页面 TextContent 拼接为连续 UTF-16 字符串与 span 偏移映射。
 * divIndex 与 PDF.js TextLayer.textDivs 保持严格一一对应（仅计入含 str 的项）。
 */
export function buildPageTextIndex(content: { items: ReadonlyArray<unknown> }): PageTextIndex {
  const parts: string[] = []
  const spans: TextSpan[] = []
  let divIndex = 0
  let offset = 0

  for (const item of content.items) {
    if (!isTextContentItem(item)) continue
    const currentDivIndex = divIndex++
    if (item.str.length > 0) {
      const startOffset = offset
      parts.push(item.str)
      offset += item.str.length
      spans.push({ divIndex: currentDivIndex, startOffset, endOffset: offset })
    }
    if (item.hasEOL) {
      parts.push('\n')
      offset += 1
    }
  }

  return { text: parts.join(''), spans }
}

/** 匹配时折叠换行和空格，绘制时仍用 PDF.js 原文的 UTF-16 区间。 */
function searchText(text: string, caseSensitive: boolean): string {
  const spaced = text.replace(/\s+/gu, ' ')
  return caseSensitive ? spaced : spaced.toLowerCase()
}

export function findMatchesInText(
  text: string,
  query: string,
  pageNumber: number,
  options: SearchOptions
): SearchMatch[] {
  const needle = searchText(query.trim(), options.caseSensitive)
  if (!needle || !text) return []
  const folded = searchText(text, options.caseSensitive)
  const matches: SearchMatch[] = []
  let cursor = folded.indexOf(needle)
  if (cursor < 0) return []

  // 普通等长文本直接复用偏移。单个字符转小写后可能扩展，起点与终点须分开映射。
  const starts: number[] = []
  const ends: number[] = []
  if (/\s{2}/u.test(text) || folded.length !== text.length) {
    for (const part of text.matchAll(/\s+|\S/gu)) {
      const size = searchText(part[0], options.caseSensitive).length
      for (let j = 0; j < size; j++) {
        starts.push(part.index)
        ends.push(part.index + part[0].length)
      }
    }
  }
  while (cursor >= 0) {
    const end = cursor + needle.length
    const startOffset = starts[cursor] ?? cursor
    const endOffset = ends[end - 1] ?? end
    const matchIndexOnPage = matches.length
    matches.push({
      id: `${pageNumber}:${matchIndexOnPage}:${startOffset}:${endOffset}`,
      pageNumber, matchIndexOnPage, startOffset, endOffset
    })
    cursor = folded.indexOf(needle, end)
  }
  return matches
}

/** 将全局页内 UTF-16 匹配区间映射为各个 textDiv 的局部字符偏移。 */
export function findTextRangesForMatch(
  spans: readonly TextSpan[],
  startOffset: number,
  endOffset: number
): TextRangeSegment[] {
  if (endOffset <= startOffset || spans.length === 0) return []
  const segments: TextRangeSegment[] = []
  for (const span of spans) {
    if (span.endOffset <= startOffset) continue
    if (span.startOffset >= endOffset) break
    const localStart = Math.max(0, startOffset - span.startOffset)
    const localEnd = Math.min(span.endOffset - span.startOffset, endOffset - span.startOffset)
    if (localEnd > localStart) {
      segments.push({ divIndex: span.divIndex, localStart, localEnd })
    }
  }
  return segments
}

const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

export interface SearchRunCallbacks {
  signal?: AbortSignal
  yieldEvery?: number
  onProgress?(matches: SearchMatch[], done: boolean, skippedPages: number): void
}

/** 仅按需通过 getTextContent() 惰性缓存整本 PDF 的页内文字，绝不离屏渲染 Canvas。 */
export class PdfSearchService {
  private readonly cache = new Map<number, PageTextIndex>()
  private readonly pending = new Map<number, Promise<PageTextIndex>>()
  private disposed = false

  constructor(private readonly pdf: SearchDocumentLike) {}

  dispose(): void {
    this.disposed = true
    this.cache.clear()
    this.pending.clear()
  }

  seedPage(pageNumber: number, content: { items: ReadonlyArray<unknown> }): PageTextIndex {
    const existing = this.cache.get(pageNumber)
    if (existing) return existing
    const built = buildPageTextIndex(content)
    if (!this.disposed) this.cache.set(pageNumber, built)
    return built
  }

  async getPageText(pageNumber: number): Promise<PageTextIndex> {
    const cached = this.cache.get(pageNumber)
    if (cached) return cached

    const inflight = this.pending.get(pageNumber)
    if (inflight) return inflight

    const task = (async (): Promise<PageTextIndex> => {
      const page = await this.pdf.getPage(pageNumber)
      const content = await page.getTextContent({ includeMarkedContent: true })
      const index = buildPageTextIndex(content)
      if (!this.disposed) this.cache.set(pageNumber, index)
      return index
    })().finally(() => {
      this.pending.delete(pageNumber)
    })

    this.pending.set(pageNumber, task)
    return task
  }

  async search(query: string, options: SearchOptions, callbacks?: SearchRunCallbacks): Promise<SearchMatch[]> {
    const signal = callbacks?.signal
    if (!query.trim() || signal?.aborted || this.disposed) {
      if (!signal?.aborted && !this.disposed) callbacks?.onProgress?.([], true, 0)
      return []
    }

    const yieldEvery = Math.max(1, callbacks?.yieldEvery ?? 20)
    const allMatches: SearchMatch[] = []
    let processedSinceYield = 0
    let skippedPages = 0

    for (let pageNumber = 1; pageNumber <= this.pdf.numPages; pageNumber++) {
      if (signal?.aborted || this.disposed) return []
      const pageIndex = await this.getPageText(pageNumber).catch(() => null)
      if (signal?.aborted || this.disposed) return []

      if (!pageIndex) skippedPages++
      else {
        for (const match of findMatchesInText(pageIndex.text, query, pageNumber, options)) {
          allMatches.push(match)
        }
      }

      processedSinceYield++
      if (processedSinceYield >= yieldEvery && pageNumber < this.pdf.numPages) {
        processedSinceYield = 0
        callbacks?.onProgress?.([...allMatches], false, skippedPages)
        await yieldToEventLoop()
        if (signal?.aborted || this.disposed) return []
      }
    }

    if (!signal?.aborted && !this.disposed) {
      callbacks?.onProgress?.([...allMatches], true, skippedPages)
    }
    return allMatches
  }
}
