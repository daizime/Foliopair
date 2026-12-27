import type { DocumentRecord, IndexOriginalPagesInput, PaperFlowAPI } from '../../../../shared/contracts'
import { collectPageText, type SearchDocumentLike } from '../reader/pdf-search'

type Paper = Pick<DocumentRecord, 'id' | 'displayTitle' | 'isTemporary'>
type PageBatch = IndexOriginalPagesInput['pages']

export interface OriginalIndexProgress {
  completed: number
  failed: number
  indexedPages: number
  emptyPages: number
  currentTitle?: string
}

interface IndexSources {
  api: Pick<PaperFlowAPI, 'getOriginalIndex' | 'indexOriginalPages' | 'readPdfBytes'>
  load(bytes: Uint8Array): { promise: Promise<SearchDocumentLike>; destroy(): Promise<void> }
  canIndex?(id: string): boolean
}

export const initialProgress: OriginalIndexProgress = { completed: 0, failed: 0, indexedPages: 0, emptyPages: 0 }

/** 仅保留一个后台 PDF。已提交的页才参与进度，下次从 SQLite 的实际页码续建。 */
export async function indexOriginalDocuments(
  documents: readonly Paper[],
  { api, load, canIndex }: IndexSources,
  signal: AbortSignal,
  report: (progress: OriginalIndexProgress) => void
): Promise<void> {
  const progress = { ...initialProgress }
  let lastReport = -Infinity
  function publish(): void {
    // 刷新还会触发搜索，限制频率，避免长文献频繁重绘整个工作区。
    if (signal.aborted || performance.now() - lastReport < 500) return
    lastReport = performance.now()
    report({ ...progress })
  }

  async function indexOne(id: string): Promise<void> {
    function checkActive(): void {
      signal.throwIfAborted()
      if (canIndex && !canIndex(id)) throw new Error('文献已移除')
    }
    checkActive()
    const saved = await api.getOriginalIndex(id)
    checkActive()
    const done = new Set(saved.indexedPages)
    progress.indexedPages += done.size
    progress.emptyPages += saved.emptyPages
    if (saved.pageCount && done.size === saved.pageCount) {
      progress.completed++
      return
    }

    const bytes = await api.readPdfBytes(id)
    checkActive()
    const task = load(bytes)
    let closing: Promise<void> | undefined
    const close = (): void => { closing ??= task.destroy().catch(() => {}) }
    signal.addEventListener('abort', close, { once: true })
    try {
      const pdf = await task.promise
      let batch: PageBatch = []
      let units = 0
      let missing = false
      const flush = async (): Promise<void> => {
        if (!batch.length) return
        checkActive()
        await api.indexOriginalPages({ documentId: id, pageCount: pdf.numPages, pages: batch })
        checkActive()
        progress.indexedPages += batch.length
        progress.emptyPages += batch.filter(page => !page.text.trim()).length
        batch = []
        units = 0
        publish()
      }
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        if (done.has(pageNumber)) continue
        // 将可交互事件让给阅读器，避免集中打开页面或保留文字层、位图。
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        checkActive()
        let text: string
        try {
          const page = await pdf.getPage(pageNumber)
          try {
            checkActive()
            const content = await page.getTextContent({ includeMarkedContent: true })
            text = collectPageText(content).replaceAll('\0', '')
          } finally {
            if (!page.destroyed) page.cleanup?.()
          }
        } catch {
          checkActive()
          missing = true
          continue
        }
        // 损坏或超出单页上限的页面保留缺口，扫描页则明确写入空文本。
        if (text.length > 1_000_000) {
          missing = true
          continue
        }
        batch.push({ pageNumber, text })
        units += text.length
        // 批内原有文本少于 256k，加一页最多 1M，始终低于 IPC 的 2M 限额。
        if (batch.length === 16 || units >= 256_000) await flush()
      }
      await flush()
      if (missing) progress.failed++
      else progress.completed++
    } finally {
      signal.removeEventListener('abort', close)
      close()
      await closing
    }
  }

  for (const paper of documents) {
    if (signal.aborted) return
    if (paper.isTemporary) continue
    progress.currentTitle = paper.displayTitle
    publish()
    try {
      await indexOne(paper.id)
    } catch {
      if (signal.aborted) return
      progress.failed++
    }
  }
  if (!signal.aborted) report({ ...progress, currentTitle: undefined })
}
