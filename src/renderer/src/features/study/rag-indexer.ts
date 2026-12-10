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

export interface DocumentRagIndexCoordinator {
  indexAnalyzedPage(documentId: string, pageNumber: number, layout: PageLayoutResult): void
  ensureDocumentIndexed(
    handle: RagIndexableDocumentHandle,
    options?: { priorityPages?: readonly number[]; maxPages?: number }
  ): Promise<DocumentRagStatus | null>
  dispose(): void
}

/** 创建前端文档 RAG 后台增量索引协调器（去重指纹 + 防抖批量 IPC 落库）。 */
export function createDocumentRagIndexer(): DocumentRagIndexCoordinator {
  const fingerprints = new Map<string, string>()
  const pendingPagesByDoc = new Map<string, Map<number, RagChunkInput[]>>()
  const flushTimers = new Map<string, number>()
  const inFlightEnsure = new Map<string, Promise<DocumentRagStatus | null>>()

  const flushDocument = async (documentId: string): Promise<DocumentRagStatus | null> => {
    const pending = pendingPagesByDoc.get(documentId)
    if (!pending || pending.size === 0) return null
    const entries = Array.from(pending.entries()).sort((a, b) => a[0] - b[0])
    pending.clear()
    let latestStatus: DocumentRagStatus | null = null
    for (let i = 0; i < entries.length; i += UPSERT_PAGE_BATCH_SIZE) {
      const slice = entries.slice(i, i + UPSERT_PAGE_BATCH_SIZE)
      try {
        latestStatus = await window.paperflow.upsertDocumentRagChunks({
          documentId,
          pages: slice.map(([pageNumber, chunks]) => ({ pageNumber, chunks }))
        })
      } catch {
        // 文献关闭或正在删除时忽略延迟写入异常
      }
    }
    return latestStatus
  }

  const indexAnalyzedPage = (documentId: string, pageNumber: number, layout: PageLayoutResult): void => {
    if (!documentId || pageNumber < 1) return
    const key = `${documentId}:${pageNumber}`
    const fp = computePageLayoutFingerprint(layout)
    if (fingerprints.get(key) === fp) return
    fingerprints.set(key, fp)

    const chunks = extractRagChunksFromPageLayout(pageNumber, layout)
    let pageMap = pendingPagesByDoc.get(documentId)
    if (!pageMap) {
      pageMap = new Map<number, RagChunkInput[]>()
      pendingPagesByDoc.set(documentId, pageMap)
    }
    pageMap.set(pageNumber, chunks)

    const prevTimer = flushTimers.get(documentId)
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer)
    }
    const timer = window.setTimeout(() => {
      flushTimers.delete(documentId)
      void flushDocument(documentId)
    }, 240)
    flushTimers.set(documentId, timer)
  }

  const ensureDocumentIndexed = async (
    handle: RagIndexableDocumentHandle,
    options?: { priorityPages?: readonly number[]; maxPages?: number }
  ): Promise<DocumentRagStatus | null> => {
    const docId = handle.documentId
    if (!docId) return null

    const existingPromise = inFlightEnsure.get(docId)
    if (existingPromise) return existingPromise

    const task = (async (): Promise<DocumentRagStatus | null> => {
      const prevTimer = flushTimers.get(docId)
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer)
        flushTimers.delete(docId)
      }
      await flushDocument(docId)

      let status: DocumentRagStatus
      try {
        status = await window.paperflow.getDocumentRagStatus(docId)
      } catch {
        return null
      }

      const pageCount = handle.getPageCount()
      if (pageCount <= 0) return status

      const indexedSet = new Set(status.indexedPages)
      const currentPage = handle.getPageNumber()
      const defaults = [currentPage, currentPage + 1, currentPage - 1, 1, 2, pageCount]
      const missingPages = selectPagesToIndex(
        pageCount,
        indexedSet,
        [...(options?.priorityPages ?? []), ...defaults],
        options?.maxPages ?? 40
      )
      if (missingPages.length === 0) return status

      const cachedLayouts = handle.getLayouts()
      const batchPages: Array<{ pageNumber: number; chunks: RagChunkInput[] }> = []

      for (const pageNum of missingPages) {
        if (handle.documentId !== docId) break
        let layout = cachedLayouts.get(pageNum) ?? null
        if (!layout) {
          layout = await handle.analyzePage(pageNum).catch(() => null)
          if (layout && handle.documentId === docId) {
            handle.applyAnalyzedLayout?.(pageNum, layout)
          }
        }
        if (!layout) continue
        fingerprints.set(`${docId}:${pageNum}`, computePageLayoutFingerprint(layout))
        batchPages.push({
          pageNumber: pageNum,
          chunks: extractRagChunksFromPageLayout(pageNum, layout)
        })
        if (batchPages.length >= 8) {
          const toUpload = batchPages.splice(0, batchPages.length)
          try {
            status = await window.paperflow.upsertDocumentRagChunks({
              documentId: docId,
              pages: toUpload
            })
          } catch {
            // 忽略单批失败
          }
          await new Promise<void>(resolve => window.setTimeout(resolve, 0))
        }
      }

      if (batchPages.length > 0 && handle.documentId === docId) {
        try {
          status = await window.paperflow.upsertDocumentRagChunks({
            documentId: docId,
            pages: batchPages
          })
        } catch {
          // 忽略尾批失败
        }
      }
      return status
    })()

    inFlightEnsure.set(docId, task)
    try {
      return await task
    } finally {
      if (inFlightEnsure.get(docId) === task) {
        inFlightEnsure.delete(docId)
      }
    }
  }

  const dispose = (): void => {
    for (const timer of flushTimers.values()) {
      window.clearTimeout(timer)
    }
    flushTimers.clear()
    pendingPagesByDoc.clear()
    inFlightEnsure.clear()
  }

  return { indexAnalyzedPage, ensureDocumentIndexed, dispose }
}
