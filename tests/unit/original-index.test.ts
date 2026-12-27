import { expect, test, vi } from 'vitest'
import type { IndexOriginalPagesInput, OriginalIndexState } from '../../src/shared/contracts'
import { indexOriginalPagesInputSchema } from '../../src/shared/schemas'
import {
  indexOriginalDocuments,
  initialProgress,
  type OriginalIndexProgress
} from '../../src/renderer/src/features/library/original-index'

// 合成 PDF.js 文本和本地库，内存记录每次实际读取、提交与释放。
const paper = { id: 'c58b84bc-e319-4528-b171-2b7568f0a8c2', displayTitle: 'Synthetic study' }
function fixture(count: number, textFor: (page: number) => string = page => 'Page ' + page) {
  const saved = new Map<number, string>()
  const api = {
    getOriginalIndex: vi.fn(async (): Promise<OriginalIndexState> => ({
      pageCount: count,
      indexedPages: [...saved.keys()],
      emptyPages: [...saved.values()].filter(text => !text.trim()).length
    })),
    readPdfBytes: vi.fn(async () => new Uint8Array(1)),
    indexOriginalPages: vi.fn(async (batch: IndexOriginalPagesInput) => {
      indexOriginalPagesInputSchema.parse(batch)
      for (const page of batch.pages) saved.set(page.pageNumber, page.text)
    })
  }
  const cleanup = vi.fn()
  const destroy = vi.fn(async () => {})
  const getPage = vi.fn(async (page: number) => ({
    cleanup,
    getTextContent: async () => ({ items: [{ str: textFor(page), hasEOL: true }] })
  }))
  const load = vi.fn(() => ({ promise: Promise.resolve({ numPages: count, getPage }), destroy }))
  const reports: OriginalIndexProgress[] = []
  const run = (controller = new AbortController(), canIndex?: (id: string) => boolean): Promise<void> =>
    indexOriginalDocuments(
      [{ ...paper, isTemporary: true }, paper], { api, load, canIndex }, controller.signal,
      report => reports.push(report)
    )
  return { api, saved, cleanup, destroy, getPage, load, reports, run }
}

test('原文索引只处理正式文献，按批提交、清空字符、记录扫描页并释放 PDF', async () => {
  const f = fixture(19, page => page === 1 ? '' : 'Syn\0thetic')
  await f.run()
  expect(f.api.getOriginalIndex).toHaveBeenCalledTimes(1)
  expect(f.api.indexOriginalPages.mock.calls.map(([batch]) => batch.pages.length)).toEqual([16, 3])
  expect(f.saved.get(2)).toBe('Synthetic\n')
  expect(f.reports.at(-1)).toMatchObject({ completed: 1, failed: 0, emptyPages: 1, indexedPages: 19 })
  expect(f.cleanup).toHaveBeenCalledTimes(19)
  expect(f.destroy).toHaveBeenCalledTimes(1)
  await f.run()
  expect(f.api.readPdfBytes).toHaveBeenCalledTimes(1)
  expect(f.reports.at(-1)).toMatchObject({ completed: 1, indexedPages: 19, emptyPages: 1 })
})

test('暂停后续建已持久化的页不再读取，未落库部分可恢复', async () => {
  const stop = new AbortController()
  const f = fixture(20, page => {
    if (page === 17) stop.abort()
    return 'Synthetic'
  })
  await f.run(stop)
  expect(f.saved.size).toBe(16)
  expect(f.destroy).toHaveBeenCalledTimes(1)
  f.getPage.mockClear()
  await f.run()
  expect(f.getPage.mock.calls.flat()).toEqual([17, 18, 19, 20])
  expect(f.saved.size).toBe(20)
  expect(f.destroy).toHaveBeenCalledTimes(2)
})

test('索引不截断损坏或超限页，继续处理其他页面，恢复时只补缺口', async () => {
  let broken = true
  const f = fixture(6, page => {
    if (broken && page === 2) throw new Error('Synthetic malformed page')
    if (broken && page === 4) return 'x'.repeat(1_000_001)
    return page % 2 ? 'a'.repeat(800_000) : 'recovered'
  })
  await f.run()
  expect([...f.saved.keys()]).toEqual([1, 3, 5, 6])
  expect(f.cleanup).toHaveBeenCalledTimes(6)
  expect(f.reports.at(-1)).toMatchObject({ completed: 0, indexedPages: 4, failed: 1 })
  f.getPage.mockClear()
  broken = false
  await f.run()
  expect(f.getPage.mock.calls.flat()).toEqual([2, 4])
  expect(f.reports.at(-1)).toMatchObject({ completed: 1, indexedPages: 6, failed: 0 })
})

test('准备删除文献时不再发出页写入，仍释放工作进程', async () => {
  let removed = false
  const f = fixture(1, () => { removed = true; return 'late' })
  await f.run(undefined, () => !removed)
  expect(f.saved.size).toBe(0)
  expect(f.api.indexOriginalPages).not.toHaveBeenCalled()
  expect(f.destroy).toHaveBeenCalledOnce()
})

test('无法读取的文件不打开后台 PDF，也不误报完成', async () => {
  const f = fixture(3)
  f.api.readPdfBytes.mockRejectedValueOnce(new Error('Synthetic missing file'))
  await f.run()
  expect(f.load).not.toHaveBeenCalled()
  expect(f.reports.at(-1)).toEqual({ ...initialProgress, failed: 1 })
})
