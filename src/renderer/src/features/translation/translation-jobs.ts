import type { TranslatePageInput, TranslatePageResult } from '../../../../shared/contracts'
import { formatTranslationErrorMessage, isCancelledTranslation } from './translation-error'

export type ManualResult =
  | { status: 'completed'; result: TranslatePageResult }
  | { status: 'failed'; message: string }
  | { status: 'cancelled' | 'busy' }

export interface TranslationActions {
  run(input: TranslatePageInput, blockKey?: string): Promise<ManualResult>
  cancel(documentId: string): void
  pendingBlocks: Readonly<Record<string, Set<string>>>
}

// 同一文献的整页、连续译和预译共用一个位置，单块重译按块独立互斥。
// 取消立即释放占位，迟到的旧响应不能结算新任务。
export class TranslationJobs {
  private readonly active = new Map<string, Map<string, AbortController>>()

  begin(documentId: string, key = ''): AbortSignal | undefined {
    const jobs = this.active.get(documentId) ?? new Map<string, AbortController>()
    if (jobs.has(key)) return
    const task = new AbortController()
    jobs.set(key, task)
    this.active.set(documentId, jobs)
    return task.signal
  }

  finish(documentId: string, signal: AbortSignal, key = ''): boolean {
    const jobs = this.active.get(documentId)
    if (jobs?.get(key)?.signal !== signal) return false
    jobs.delete(key)
    if (!jobs.size) this.active.delete(documentId)
    return true
  }

  cancel(documentId: string): void {
    const jobs = this.active.get(documentId)
    this.active.delete(documentId)
    jobs?.forEach(task => task.abort())
  }

  get documentIds(): string[] {
    return [...this.active.keys()]
  }

  async runManual(
    input: TranslatePageInput,
    blockKey: string | undefined,
    translate: (input: TranslatePageInput) => Promise<TranslatePageResult>,
    onPage: (id: string, page: number | null) => void,
    onBlock: (id: string, key: string, pending: boolean) => void
  ): Promise<ManualResult> {
    const { documentId, pageNumber } = input
    const key = blockKey === undefined ? '' : pageNumber + ':' + blockKey
    const task = this.begin(documentId, key)
    if (!task) return { status: 'busy' }
    try {
      if (blockKey === undefined) onPage(documentId, pageNumber)
      else onBlock(documentId, blockKey, true)
      const result = await translate(input)
      return task.aborted ? { status: 'cancelled' } : { status: 'completed', result }
    } catch (error) {
      const message = formatTranslationErrorMessage(error)
      return task.aborted || isCancelledTranslation(error) ? { status: 'cancelled' } : { status: 'failed', message }
    } finally {
      if (this.finish(documentId, task, key)) {
        if (blockKey === undefined) onPage(documentId, null)
        else onBlock(documentId, blockKey, false)
      }
    }
  }
}
