import type { DocumentRagStatus, RagChunkInput, RagChunkRect } from '../../../../shared/contracts'
import {
  computeStableTranslationBlockKey,
  hashTranslationBlockSource,
  type AnalyzedBlock,
  type AnalyzedSentence,
  type PageLayoutResult
} from '../reader/layout-analysis'

const MAX_CHUNK_CHARS = 720
const MAX_CHUNKS_PER_PAGE = 150
const MAX_RECTS_PER_CHUNK = 120
const UPSERT_PAGE_BATCH_SIZE = 24

function sanitizeRagText(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code === 0x7f || (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      out += ' '
    } else {
      out += raw[i]
    }
  }
  return out.replace(/[ \t]+/g, ' ').trim()
}

function sanitizeHeading(raw: string): string {
  const clean = sanitizeRagText(raw).replace(/\s+/g, ' ').trim()
  return clean.slice(0, 240)
}

function sanitizeRects(rects: readonly RagChunkRect[]): RagChunkRect[] {
  const out: RagChunkRect[] = []
  for (const r of rects) {
    if (
      !Number.isFinite(r.x) ||
      !Number.isFinite(r.y) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height)
    ) {
      continue
    }
    out.push({
      x: r.x,
      y: r.y,
      width: Math.max(0, r.width),
      height: Math.max(0, r.height)
    })
    if (out.length >= MAX_RECTS_PER_CHUNK) break
  }
  return out
}

function makeChunkInput(options: {
  pageNumber: number
  chunkOrder: number
  block: AnalyzedBlock
  blockKey: string
  partIdx: number
  sectionHeading: string
  sentences: readonly AnalyzedSentence[]
}): RagChunkInput | null {
  const { pageNumber, chunkOrder, block, blockKey, partIdx, sectionHeading, sentences } = options
  const rawText = sentences.map(s => s.text).join(' ')
  const cleanText = sanitizeRagText(rawText).slice(0, 7800)
  if (!cleanText) return null

  const sentenceIds = sentences.map(s => s.id).filter(Boolean).slice(0, 120)
  const rawRects = sentences.flatMap(s => (s.rects.length > 0 ? s.rects : [s.bounds]))
  const rects = sanitizeRects(rawRects.length > 0 ? rawRects : [block.bounds])

  return {
    chunkId: `p${pageNumber}:${blockKey}:${partIdx}`.slice(0, 160),
    pageNumber,
    chunkOrder,
    blockKey: blockKey.slice(0, 96),
    sectionKind: block.kind,
    ...(sectionHeading ? { sectionHeading } : {}),
    text: cleanText,
    sentenceIds,
    rects,
    sourceHash: hashTranslationBlockSource(cleanText)
  }
}

/**
 * 将单页版面分析结果切片为带精确句子 ID 与坐标绑定的 RAG 语义切片。
 * 短/中等自然段保持完整块，超长段按自然句边界切分为 520–720 字左右的连续切片。
 */
export function extractRagChunksFromPageLayout(pageNumber: number, layout: PageLayoutResult): RagChunkInput[] {
  if (!layout.hasText || layout.blocks.length === 0) return []
  const chunks: RagChunkInput[] = []
  let currentHeading = ''

  for (const block of layout.blocks) {
    if (chunks.length >= MAX_CHUNKS_PER_PAGE) break
    const blockKey = computeStableTranslationBlockKey(block)
    const blockText = sanitizeRagText(block.sentences.map(s => s.text).join(' '))
    if (!blockText) continue

    if (block.kind === 'heading') {
      currentHeading = sanitizeHeading(blockText)
    }

    if (block.sentences.length <= 3 || blockText.length <= MAX_CHUNK_CHARS) {
      const item = makeChunkInput({
        pageNumber,
        chunkOrder: chunks.length,
        block,
        blockKey,
        partIdx: 0,
        sectionHeading: currentHeading,
        sentences: block.sentences
      })
      if (item) chunks.push(item)
      continue
    }

    let group: AnalyzedSentence[] = []
    let groupChars = 0
    let partIdx = 0
    const flushGroup = (): void => {
      if (group.length === 0 || chunks.length >= MAX_CHUNKS_PER_PAGE) {
        group = []
        groupChars = 0
        return
      }
      const item = makeChunkInput({
        pageNumber,
        chunkOrder: chunks.length,
        block,
        blockKey,
        partIdx,
        sectionHeading: currentHeading,
        sentences: group
      })
      if (item) {
        chunks.push(item)
        partIdx += 1
      }
      group = []
      groupChars = 0
    }

    for (const sentence of block.sentences) {
      const sentLen = sentence.text.length
      if (group.length > 0 && groupChars + sentLen > MAX_CHUNK_CHARS) {
        flushGroup()
      }
      group.push(sentence)
      groupChars += sentLen + 1
    }
    flushGroup()
  }

  return chunks
}

/** 计算页面版面结构指纹，防止同一页面反复触发冗余 SQLite 索引写入。 */
export function computePageLayoutFingerprint(layout: PageLayoutResult): string {
  const sigSource = `${layout.hasText ? '1' : '0'}:${layout.blocks.length}:${layout.sentences.length}:${layout.blocks
    .map(b => `${computeStableTranslationBlockKey(b)}#${b.sentences.length}`)
    .join('|')}`
  return hashTranslationBlockSource(sigSource)
}

/** 从尚未入库的页码中按“当前邻近优先 + 首中尾全篇覆盖”筛选待分析页码集合。 */
export function selectPagesToIndex(
  pageCount: number,
  indexedPages: ReadonlySet<number>,
  priorityPages: readonly number[] = [],
  maxPages = 40
): number[] {
  if (pageCount <= 0) return []
  const picked: number[] = []
  const seen = new Set<number>()
  const addPage = (pageNum: number): void => {
    const p = Math.trunc(pageNum)
    if (p < 1 || p > pageCount || indexedPages.has(p) || seen.has(p)) return
    seen.add(p)
    picked.push(p)
  }

  for (const p of priorityPages) {
    addPage(p)
    if (picked.length >= maxPages) return picked
  }

  if (pageCount <= maxPages) {
    for (let p = 1; p <= pageCount; p += 1) {
      addPage(p)
    }
    return picked
  }

  addPage(1)
  addPage(2)
  addPage(3)
  addPage(pageCount - 1)
  addPage(pageCount)

  const remainingSlots = Math.max(0, maxPages - picked.length)
  if (remainingSlots > 0) {
    for (let i = 0; i < remainingSlots; i += 1) {
      const ratio = remainingSlots === 1 ? 0.5 : i / (remainingSlots - 1)
      addPage(1 + Math.round(ratio * (pageCount - 1)))
    }
  }

  return picked
}

export interface RagIndexableDocumentHandle {
  documentId: string
  getPageCount(): number
  getPageNumber(): number
  getLayouts(): ReadonlyMap<number, PageLayoutResult>
  analyzePage(pageNumber: number): Promise<PageLayoutResult | null>
  applyAnalyzedLayout?(pageNumber: number, layout: PageLayoutResult): void
}

interface IndexOptions {
  priorityPages?: readonly number[]
  maxPages?: number
}

export interface DocumentRagIndexCoordinator {
  indexAnalyzedPage(documentId: string, pageNumber: number, layout: PageLayoutResult): void
  ensureDocumentIndexed(handle: RagIndexableDocumentHandle, options?: IndexOptions): Promise<DocumentRagStatus | null>
  forgetDocument(documentId: string): void
  dispose(): void
}

interface PendingPage {
  pageNumber: number
  chunks: RagChunkInput[]
  fingerprint: string
}

/** 每篇文献独立持有队列。丢弃后，即使复用相同 ID，旧回调也只能访问已失效的队列。 */
class DocumentIndexQueue {
  private readonly fingerprints = new Map<number, string>()
  private readonly pending = new Map<number, PendingPage>()
  private timer?: number
  private flushing?: Promise<DocumentRagStatus | null>
  private ensuring?: Promise<DocumentRagStatus | null>
  private cancelEnsure?: () => void
  private disposed = false

  constructor(private readonly documentId: string) {}

  private clearTimer(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer)
    this.timer = undefined
  }

  dispose(): void {
    this.disposed = true
    this.cancelEnsure?.()
    this.clearTimer()
    this.pending.clear()
    this.fingerprints.clear()
  }

  indexPage(pageNumber: number, layout: PageLayoutResult): void {
    if (this.disposed || pageNumber < 1) return
    const fingerprint = computePageLayoutFingerprint(layout)
    if (this.fingerprints.get(pageNumber) === fingerprint) return
    const chunks = extractRagChunksFromPageLayout(pageNumber, layout)
    this.fingerprints.set(pageNumber, fingerprint)
    this.pending.set(pageNumber, { pageNumber, chunks, fingerprint })
    this.clearTimer()
    this.timer = window.setTimeout(() => { void this.flush() }, 240)
  }

  /** 按文献串行写入，定时器与主动索引共享同一批待写页面。 */
  private async flush(): Promise<DocumentRagStatus | null> {
    this.clearTimer()
    if (this.flushing) return this.flushing
    if (!this.pending.size || this.disposed) return null
    this.flushing = this.writePending()
    try {
      return await this.flushing
    } finally {
      this.flushing = undefined
    }
  }

  private async writePending(): Promise<DocumentRagStatus | null> {
    let latest: DocumentRagStatus | null = null
    while (!this.disposed && this.pending.size > 0) {
      const batch = Array.from(this.pending.values())
        .sort((a, b) => a.pageNumber - b.pageNumber)
        .slice(0, UPSERT_PAGE_BATCH_SIZE)
      for (const page of batch) this.pending.delete(page.pageNumber)
      try {
        latest = await window.paperflow.upsertDocumentRagChunks({
          documentId: this.documentId,
          pages: batch.map(({ pageNumber, chunks }) => ({ pageNumber, chunks }))
        })
      } catch {
        // 允许失败页下次重新入队，保留等待期间到达的新版面。
        for (const { pageNumber, fingerprint } of batch) {
          if (!this.pending.has(pageNumber) && this.fingerprints.get(pageNumber) === fingerprint) {
            this.fingerprints.delete(pageNumber)
          }
        }
      }
    }
    return this.disposed ? null : latest
  }

  async ensure(handle: RagIndexableDocumentHandle, options?: IndexOptions): Promise<DocumentRagStatus | null> {
    if (this.ensuring) return this.ensuring
    // 已发出的 IPC 和 PDF 分析不能撤回。先解除调用者等待，迟到结果由队列失效检查拦截。
    const cancelled = new Promise<null>(resolve => { this.cancelEnsure = () => resolve(null) })
    this.ensuring = Promise.race([cancelled, this.indexMissingPages(handle, options)])
    try {
      return await this.ensuring
    } finally {
      this.cancelEnsure = undefined
      this.ensuring = undefined
    }
  }

  private async indexMissingPages(
    handle: RagIndexableDocumentHandle,
    options?: IndexOptions
  ): Promise<DocumentRagStatus | null> {
    const isCurrent = (): boolean => !this.disposed && handle.documentId === this.documentId
    await this.flush()
    if (!isCurrent()) return null

    let status: DocumentRagStatus
    try {
      status = await window.paperflow.getDocumentRagStatus(this.documentId)
    } catch {
      return null
    }
    if (!isCurrent()) return null
    const pageCount = handle.getPageCount()
    if (pageCount <= 0) return status
    const current = handle.getPageNumber()
    const missing = selectPagesToIndex(
      pageCount,
      new Set(status.indexedPages),
      [...(options?.priorityPages ?? []), current, current + 1, current - 1, 1, 2, pageCount],
      options?.maxPages ?? 40
    )
    if (!missing.length) return status
    const cached = handle.getLayouts()
    for (const pageNumber of missing) {
      if (!isCurrent()) return null
      const known = cached.get(pageNumber)
      const layout = known ?? await handle.analyzePage(pageNumber).catch(() => null)
      if (!isCurrent()) return null
      if (!layout) continue
      // 先登记指纹，避免 applyAnalyzedLayout 回调再次调度相同的页面。
      this.indexPage(pageNumber, layout)
      if (!known) handle.applyAnalyzedLayout?.(pageNumber, layout)
      if (this.pending.size >= 8) status = (await this.flush()) ?? status
    }
    if (!isCurrent()) return null
    const latest = await this.flush()
    return isCurrent() ? latest ?? status : null
  }
}

export function createDocumentRagIndexer(): DocumentRagIndexCoordinator {
  const documents = new Map<string, DocumentIndexQueue>()
  const queueFor = (documentId: string): DocumentIndexQueue => {
    let queue = documents.get(documentId)
    if (!queue) {
      queue = new DocumentIndexQueue(documentId)
      documents.set(documentId, queue)
    }
    return queue
  }

  return {
    indexAnalyzedPage(documentId, pageNumber, layout) {
      if (documentId) queueFor(documentId).indexPage(pageNumber, layout)
    },
    ensureDocumentIndexed(handle, options) {
      const id = handle.documentId
      return id ? queueFor(id).ensure(handle, options) : Promise.resolve(null)
    },
    forgetDocument(documentId) {
      documents.get(documentId)?.dispose()
      documents.delete(documentId)
    },
    dispose() {
      for (const queue of documents.values()) queue.dispose()
      documents.clear()
    }
  }
}
