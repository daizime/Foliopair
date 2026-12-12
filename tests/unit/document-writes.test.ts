import { expect, test, vi } from 'vitest'
import { DocumentWrites } from '../../src/renderer/src/features/library/document-writes'
import { ReaderStateWriter } from '../../src/renderer/src/features/reader/reader-state-writer'

// 合成文献与内存回调，模拟 React 卸载期间排队的进度写入。
function setup() {
  const ids = new Set(['temp', 'keep'])
  const persist = vi.fn(async () => {})
  const forget = vi.fn()
  const writes = new DocumentWrites(id => ids.has(id), persist, forget)
  const writer = new ReaderStateWriter(writes.saveProgress)
  const save = (documentId: string) => writer.save({ documentId, pageNumber: 5, scale: 1, updatedAt: '2026-12-12T01:00:00Z' })
  return { writes, ids, save, persist, forget }
}

test('丢弃文献时拦截未发送的进度与索引，其他栏仍可保存', async () => {
  const { writes, ids, save, persist, forget } = setup()
  const last = save('temp')
  const finish = writes.beginRemoval(['temp'])
  expect(writes.canIndex('temp')).toBe(false)
  expect(writes.canIndex('keep')).toBe(true)
  expect(forget).toHaveBeenCalledExactlyOnceWith('temp')
  await writes.saveProgress({ documentId: 'keep', pageNumber: 2, scale: 1.5, updatedAt: '' })
  ids.delete('temp')
  finish()
  await last
  expect(persist).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ documentId: 'keep' }))
  expect(writes.canIndex('temp')).toBe(false)
})

test('普通关闭、删除失败或已转为正式文献时保留最新进度', async () => {
  const { writes, save, persist } = setup()
  await save('keep')
  expect(persist).toHaveBeenCalledTimes(1)
  const finish = writes.beginRemoval(['temp'])
  const pending = save('temp')
  await Promise.resolve()
  finish()
  await pending
  expect(writes.canIndex('temp')).toBe(true)
  expect(persist).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: 'temp', pageNumber: 5 }))
})

test('清空文献库与单篇删除重叠时，等到全部操作完成再核对记录', async () => {
  const { writes, save, persist, ids } = setup()
  const one = writes.beginRemoval(['temp'])
  const all = writes.beginRemoval(ids)
  const pending = save('temp')
  one()
  expect(writes.canIndex('temp')).toBe(false)
  ids.clear()
  all()
  await pending
  await save('keep')
  expect(persist).not.toHaveBeenCalled()
})
