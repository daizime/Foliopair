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

test('切换目标语言同时停止前后台任务，旧版进度和异步缓存不能混入新语言', async () => {
  const jobs = new TranslationJobs()
  const oldSettings = jobs.settingsSignal
  const revision = jobs.revision
  const batch = jobs.begin('batch')
  const preview = jobs.begin('preview')
  const prefetch = jobs.begin('doc', 'prefetch:5')
  const pending = vi.fn()
  let complete!: (result: TranslatePageResult) => void
  const translate = vi.fn<(input: TranslatePageInput) => Promise<TranslatePageResult>>(() =>
    new Promise<TranslatePageResult>(resolve => { complete = resolve }))
  const block = jobs.runManual(input, 'block', translate, vi.fn(), pending)
  expect(translate).toHaveBeenCalledWith({ ...input, clientRevision: revision })
  expect(jobs.acceptProgress({ clientRevision: revision })).toBe(true)

  jobs.resetSettings()
  expect(batch?.aborted).toBe(true)
  expect(preview?.aborted).toBe(true)
  expect(prefetch?.aborted).toBe(true)
  expect(oldSettings.aborted).toBe(true)
  expect(jobs.settingsSignal.aborted).toBe(false)
  expect(jobs.documentIds).toEqual([])
  expect(jobs.acceptProgress({ clientRevision: revision })).toBe(false)
  expect(jobs.acceptProgress({})).toBe(false)

  const replacement = jobs.begin('doc', '4:block')
  complete(result)
  expect(await block).toEqual({ status: 'cancelled' })
  expect(pending.mock.calls).toEqual([['doc', 'block', true]])
  expect(replacement?.aborted).toBe(false)
  expect(jobs.begin('doc', '4:block')).toBeUndefined()

  const next = vi.fn<(input: TranslatePageInput) => Promise<TranslatePageResult>>(async () => result)
  expect(await jobs.runManual(input, undefined, next, vi.fn(), vi.fn())).toEqual({ status: 'completed', result })
  expect(next).toHaveBeenCalledWith({ ...input, clientRevision: jobs.revision })
  expect(jobs.acceptProgress({ clientRevision: jobs.revision })).toBe(true)
})

test('取消单篇文献不改变全局设置，也不打断其他文献的连续译', () => {
  const jobs = new TranslationJobs()
  const signal = jobs.settingsSignal
  const progress = { clientRevision: jobs.revision }
  const cancelled = jobs.begin('doc')
  const background = jobs.begin('other')
  jobs.cancel('doc')
  expect(cancelled?.aborted).toBe(true)
  expect(background?.aborted).toBe(false)
  expect(signal.aborted).toBe(false)
  expect(jobs.acceptProgress(progress)).toBe(true)
})
