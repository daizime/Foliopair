import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DocumentRagStatus, PaperFlowAPI } from '../../src/shared/contracts'
import type { PageLayoutResult } from '../../src/renderer/src/features/reader/layout-analysis'
import {
  createDocumentRagIndexer,
  type RagIndexableDocumentHandle
} from '../../src/renderer/src/features/study/rag-indexer'

// 合成空白页面及 IPC 响应，仅测试索引队列的时序，不读写真实 PDF 与数据库。
function layout(pageNumber: number): PageLayoutResult {
  return {
    pageNumber, naturalWidth: 600, naturalHeight: 800, columnCount: 0, bodyFontSize: 11,
    hasText: false, blocks: [], sentences: [], filteredItems: []
  }
}

function status(documentId: string, indexedPages: number[] = []): DocumentRagStatus {
  return { documentId, indexedPages, chunkCount: 0, embeddingModel: null, embeddedChunkCount: 0 }
}

function documentHandle(documentId: string, pageCount = 1): RagIndexableDocumentHandle {
  return {
    documentId,
    getPageCount: () => pageCount,
    getPageNumber: () => 1,
    getLayouts: () => new Map(),
    analyzePage: async page => layout(page)
  }
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const upsert = vi.fn<PaperFlowAPI['upsertDocumentRagChunks']>()
const getStatus = vi.fn<PaperFlowAPI['getDocumentRagStatus']>()

beforeEach(() => {
  vi.useFakeTimers()
  upsert.mockReset().mockImplementation(async ({ documentId, pages }) => status(documentId, pages.map(p => p.pageNumber)))
  getStatus.mockReset().mockImplementation(async id => status(id))
  vi.stubGlobal('window', {
    setTimeout, clearTimeout,
    paperflow: { upsertDocumentRagChunks: upsert, getDocumentRagStatus: getStatus }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('只取消被移除文献的防抖写入，同 ID 重新打开时不沿用旧指纹', async () => {
  const indexer = createDocumentRagIndexer()
  indexer.indexAnalyzedPage('A', 1, layout(1))
  indexer.indexAnalyzedPage('B', 1, layout(1))
  indexer.forgetDocument('A')
  await vi.advanceTimersByTimeAsync(250)
  expect(upsert.mock.calls.map(([input]) => input.documentId)).toEqual(['B'])
  indexer.indexAnalyzedPage('A', 1, layout(1))
  indexer.indexAnalyzedPage('B', 1, layout(1))
  await vi.advanceTimersByTimeAsync(250)
  expect(upsert.mock.calls.map(([input]) => input.documentId)).toEqual(['B', 'A'])
})

it.each(['forgetDocument', 'dispose'])('%s 后旧版面分析不再回调或覆盖同 ID 的新任务', async action => {
  const indexer = createDocumentRagIndexer()
  const gate = deferred<PageLayoutResult>()
  const entered = deferred<void>()
  const apply = vi.fn()
  const first = indexer.ensureDocumentIndexed({
    ...documentHandle('A', 2),
    analyzePage: () => { entered.resolve(); return gate.promise },
    applyAnalyzedLayout: apply
  })
  await entered.promise
  if (action === 'forgetDocument') indexer.forgetDocument('A')
  else indexer.dispose()
  await expect(first).resolves.toBeNull()
  await indexer.ensureDocumentIndexed(documentHandle('A'))
  gate.resolve(layout(1))
  await vi.advanceTimersByTimeAsync(250)
  expect(apply).not.toHaveBeenCalled()
  expect(upsert).toHaveBeenCalledTimes(1)
})

it('同一栏换文献时，旧任务不能把新文献的布局记到旧 ID', async () => {
  const indexer = createDocumentRagIndexer()
  const pending = deferred<PageLayoutResult>()
  const apply = vi.fn()
  let active = 'A'
  const handle = {
    ...documentHandle('A', 2),
    get documentId() { return active },
    analyzePage: vi.fn(() => pending.promise),
    applyAnalyzedLayout: apply
  }
  const first = indexer.ensureDocumentIndexed(handle)
  await vi.advanceTimersByTimeAsync(0)
  expect(handle.analyzePage).toHaveBeenCalledOnce()
  active = 'B'
  pending.resolve(layout(1))
  await expect(first).resolves.toBeNull()
  expect(apply).not.toHaveBeenCalled()
  expect(upsert).not.toHaveBeenCalled()
})

it('状态查询未返回时移除文献，不再启动分析', async () => {
  const indexer = createDocumentRagIndexer()
  const gate = deferred<DocumentRagStatus>()
  const analyzePage = vi.fn(async (page: number) => layout(page))
  getStatus.mockReturnValueOnce(gate.promise)
  const first = indexer.ensureDocumentIndexed({ ...documentHandle('A'), analyzePage })
  await vi.advanceTimersByTimeAsync(0)
  expect(getStatus).toHaveBeenCalledTimes(1)
  indexer.forgetDocument('A')
  await expect(first).resolves.toBeNull()
  gate.resolve(status('A'))
  await vi.advanceTimersByTimeAsync(250)
  expect(analyzePage).not.toHaveBeenCalled()
  expect(upsert).not.toHaveBeenCalled()
})

it('首批 IPC 已发送时移除文献，停止后续批次和状态查询', async () => {
  const indexer = createDocumentRagIndexer()
  const gate = deferred<DocumentRagStatus>()
  upsert.mockReturnValueOnce(gate.promise)
  for (let i = 1; i <= 25; i++) indexer.indexAnalyzedPage('A', i, layout(i))
  const first = indexer.ensureDocumentIndexed(documentHandle('A', 25))
  expect(upsert.mock.calls[0][0].pages).toHaveLength(24)
  indexer.forgetDocument('A')
  gate.resolve(status('A'))
  await expect(first).resolves.toBeNull()
  await vi.advanceTimersByTimeAsync(250)
  expect(upsert).toHaveBeenCalledTimes(1)
  expect(getStatus).not.toHaveBeenCalled()
})

it('主动索引、版面回调与并发请求共享队列，仅失败页允许重新排队', async () => {
  const indexer = createDocumentRagIndexer()
  const handle = documentHandle('A', 9)
  handle.applyAnalyzedLayout = (page, result) => indexer.indexAnalyzedPage('A', page, result)
  upsert.mockRejectedValueOnce(new Error('合成批次写入失败'))
  await Promise.all([indexer.ensureDocumentIndexed(handle), indexer.ensureDocumentIndexed(handle)])
  await vi.advanceTimersByTimeAsync(250)
  expect(getStatus).toHaveBeenCalledTimes(1)
  expect(upsert.mock.calls.map(([input]) => input.pages.length)).toEqual([8, 1])
  const failedPage = upsert.mock.calls[0][0].pages[0].pageNumber
  const savedPage = upsert.mock.calls[1][0].pages[0].pageNumber
  indexer.indexAnalyzedPage('A', failedPage, layout(failedPage))
  indexer.indexAnalyzedPage('A', savedPage, layout(savedPage))
  await vi.advanceTimersByTimeAsync(250)
  expect(upsert).toHaveBeenCalledTimes(3)
  expect(upsert.mock.calls[2][0].pages.map(p => p.pageNumber)).toEqual([failedPage])
})
