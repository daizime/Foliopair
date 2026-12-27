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
    readonly destroyed?: boolean
    cleanup?(): unknown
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
  const spans: TextSpan[] = []
  return { text: collectPageText(content, spans), spans }
}

export function collectPageText(content: { items: ReadonlyArray<unknown> }, spans?: TextSpan[]): string {
  const parts: string[] = []
  let divIndex = 0
  let offset = 0

  for (const item of content.items) {
    if (!isTextContentItem(item)) continue
    const currentDivIndex = divIndex++
    if (item.str.length > 0) {
      const startOffset = offset
      parts.push(item.str)
      offset += item.str.length
      spans?.push({ divIndex: currentDivIndex, startOffset, endOffset: offset })
    }
    if (item.hasEOL) {
      parts.push('\n')
      offset += 1
    }
  }

  return parts.join('')
}

/** 匹配时折叠换行和空格，绘制时仍用 PDF.js 原文的 UTF-16 区间。 */
function searchText(text: string, caseSensitive: boolean): string {
  const spaced = text.replaceAll('\0', '').replace(/\s+/gu, ' ')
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
  if (text.includes('\0') || /\s{2}/u.test(text) || folded.length !== text.length) {
    // 库索引会去除嵌入的 NUL。记录折叠前的边界，确保文字层仍能指向原字符。
    for (const part of text.matchAll(/\s(?:\0*\s)*|\S/gu)) {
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
  /** 文献库跳转时先预览目标页，完整结果仍按页码排序。 */
  previewPage?: number
  yieldEvery?: number
  onProgress?(matches: SearchMatch[], done: boolean, skippedPages: number): void
}

/** 仅缓存字符串。字符与 TextLayer 的映射由当前挂载的 PdfPage 持有。 */
export class PdfSearchService {
  private readonly cache = new Map<number, string>()
  private readonly pending = new Map<number, Promise<string>>()
  private cachedUnits = 0
  private disposed = false

  constructor(private readonly pdf: SearchDocumentLike, private readonly maxUnits = 4 * 1024 * 1024) {}

  dispose(): void {
    this.disposed = true
    this.cache.clear()
    this.cachedUnits = 0
    this.pending.clear()
  }

  // 按 UTF-16 码元限制每栏缓存，超出预算时仍搜索该页，不存储额外副本。
  seedPage(pageNumber: number, text: string): void {
    if (this.disposed || this.cache.has(pageNumber) || this.cachedUnits + text.length > this.maxUnits) return
    this.cache.set(pageNumber, text)
    this.cachedUnits += text.length
  }

  private async getPageText(pageNumber: number): Promise<string> {
    const cached = this.cache.get(pageNumber)
    if (cached !== undefined) return cached

    const inflight = this.pending.get(pageNumber)
    if (inflight) return inflight

    const task = (async (): Promise<string> => {
      const page = await this.pdf.getPage(pageNumber)
      try {
        if (this.disposed) return ''
        const ready = this.cache.get(pageNumber)
        if (ready !== undefined) return ready
        const text = collectPageText(await page.getTextContent({ includeMarkedContent: true }))
        this.seedPage(pageNumber, text)
        return text
      } finally {
        if (!page.destroyed) page.cleanup?.()
      }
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
    const preview = callbacks?.previewPage
    let previewMatches: SearchMatch[] | undefined
    if (preview && preview >= 1 && preview <= this.pdf.numPages) {
      const text = await this.getPageText(preview).catch(() => null)
      if (signal?.aborted || this.disposed) return []
      if (text !== null) {
        previewMatches = findMatchesInText(text, query, preview, options)
        if (previewMatches.length) callbacks?.onProgress?.(previewMatches, false, 0)
      }
    }

    for (let pageNumber = 1; pageNumber <= this.pdf.numPages; pageNumber++) {
      if (signal?.aborted || this.disposed) return []
      if (pageNumber === preview && previewMatches) {
        for (const match of previewMatches) allMatches.push(match)
        continue
      }
      const pageText = await this.getPageText(pageNumber).catch(() => null)
      if (signal?.aborted || this.disposed) return []

      if (pageText === null) skippedPages++
      else {
        for (const match of findMatchesInText(pageText, query, pageNumber, options)) {
          allMatches.push(match)
        }
      }

      processedSinceYield++
      if (processedSinceYield >= yieldEvery && pageNumber < this.pdf.numPages) {
        processedSinceYield = 0
        if (!previewMatches?.length) callbacks?.onProgress?.([...allMatches], false, skippedPages)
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
