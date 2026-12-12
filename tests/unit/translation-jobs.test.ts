import { expect, test, vi } from 'vitest'
import type { TranslatePageInput, TranslatePageResult } from '../../src/shared/contracts'
import { TranslationJobs } from '../../src/renderer/src/features/translation/translation-jobs'

// 合成任务。用可控 Promise 模拟迟到的 IPC 回复，不请求翻译服务。
const input: TranslatePageInput = { documentId: 'doc', pageNumber: 4, blocks: [] }
const result: TranslatePageResult = {
  documentId: 'doc', pageNumber: 4, items: [], translatedCount: 1, fromCacheCount: 0
}

test('同一文献的主副栏与批量任务互斥，不阻塞其他文献或单块', async () => {
  const jobs = new TranslationJobs()
  const token = jobs.begin('doc')
  const translate = vi.fn(async () => result)
  const page = vi.fn()
  const block = vi.fn()
  expect(await jobs.runManual(input, undefined, translate, page, block)).toEqual({ status: 'busy' })
  expect(translate).not.toHaveBeenCalled()
  expect(await jobs.runManual(input, 'b1', translate, page, block)).toEqual({ status: 'completed', result })
  expect(page).not.toHaveBeenCalled()
  expect(block.mock.calls).toEqual([['doc', 'b1', true], ['doc', 'b1', false]])
  expect(jobs.begin('other')).toBeDefined()
  jobs.cancel('doc')
  expect(token?.aborted).toBe(true)
  expect(jobs.documentIds).toEqual(['other'])
})

test('取消后立即重试同一页，旧任务即使成功也不能清除新任务的进度', async () => {
  const jobs = new TranslationJobs()
  const page = vi.fn()
  const promises: ((r: TranslatePageResult) => void)[] = []
  const start = () => jobs.runManual(input, undefined, () =>
    new Promise(resolve => promises.push(resolve)), page, vi.fn())
  const old = start()
  jobs.cancel('doc')
  const current = start()
  promises[0](result)
  expect(await old).toEqual({ status: 'cancelled' })
  expect(jobs.begin('doc')).toBeUndefined()
  expect(page.mock.calls).toEqual([['doc', 4], ['doc', 4]])
  promises[1](result)
  expect(await current).toEqual({ status: 'completed', result })
  expect(page).toHaveBeenLastCalledWith('doc', null)
  expect(jobs.documentIds).toEqual([])
})

test('同一块不重复发出，取消后迟到的错误不覆盖下一次请求', async () => {
  const jobs = new TranslationJobs()
  const pending = vi.fn()
  let reject!: (error: Error) => void
  const translate = () => new Promise<TranslatePageResult>((_, fail) => { reject = fail })
  const old = jobs.runManual(input, 'b1', translate, vi.fn(), pending)
  expect(await jobs.runManual(input, 'b1', translate, vi.fn(), pending)).toEqual({ status: 'busy' })
  jobs.cancel('doc')
  reject(new Error('HTTP 429'))
  expect(await old).toEqual({ status: 'cancelled' })
  expect(pending).toHaveBeenCalledTimes(1)
  expect(jobs.documentIds).toEqual([])
})

test('真实失败返回可读信息并释放本页，可再次申请连续译', async () => {
  const jobs = new TranslationJobs()
  const failure = await jobs.runManual(input, undefined, async () => {
    throw new Error("Error invoking remote method 'synthetic': Error: HTTP 429")
  }, vi.fn(), vi.fn())
  expect(failure).toEqual({ status: 'failed', message: 'HTTP 429' })
  expect(jobs.begin('doc')).toBeDefined()
})
