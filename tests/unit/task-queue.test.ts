import { describe, expect, test } from 'vitest'
import type { DocumentRecord } from '../../src/shared/contracts'
import {
  taskPageStates, makeTask, nextTaskPage, pendingPages, readTasks, reconcileTasks, settlePage, writeTasks,
  type TranslationTask
} from '../../src/renderer/src/features/translation/task-queue'

// 全部使用合成文献元数据与内存存储，不读取实际用户文献、密钥或浏览器存储。
function doc(n = 1, pageCount: number | null = 8): DocumentRecord {
  return {
    id: '10000000-0000-4000-8000-' + String(n).padStart(12, '0'),
    displayTitle: '合成标题 ' + n, originalFilename: 'synthetic.pdf', pageCount,
    byteSize: 1024, importedAt: '2026-01-01T00:00:00Z', starred: false, tags: [],
    folderId: null, readingStatus: 'unread'
  }
}

function roundTrip(tasks: TranslationTask[]) {
  let raw = ''
  writeTasks({ setItem: (_, value) => { raw = value } }, tasks)
  return { raw, tasks: readTasks({ getItem: () => raw }) }
}

describe('翻译任务范围与断点', () => {
  test('仅提升当前文献已选且未执行的阅读页，返回证据页不重复计费或改变任务范围', () => {
    const task = makeTask(doc(), '中文', '2-5,8', false)
    const next = nextTaskPage(task.documentId, task.pages, task.skipReferences)
    const read = (page: number) => ({ documentId: task.documentId, page })
    expect([next(read(5)), next(read(5)), next(read(7)), next({ documentId: doc(2).id, page: 8 }), next(null)])
      .toEqual([5, 2, 3, 4, 8])
    expect(next(read(2))).toBeUndefined()
    expect(task.pages).toEqual([2, 3, 4, 5, 8])
    const resume = nextTaskPage(task.documentId, [2, 5, 8], false)
    expect([resume(read(4)), resume(read(8)), resume(read(8))]).toEqual([2, 8, 5])
    const ordered = nextTaskPage(task.documentId, [2, 5, 8], true)
    expect([ordered(read(8)), ordered(read(8)), ordered(read(8))]).toEqual([2, 5, 8])
  })
  test('空白选择全文，支持合并重叠区间，保持文献顺序', () => {
    expect(makeTask(doc(), '中文', '  ', true).pages).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(makeTask(doc(), '中文', '8， 3 - 5, 4至6 2~3, 8', false).pages).toEqual([2, 3, 4, 5, 6, 8])
  })

  test.each(['1,', '1，,2', '1 -', '-2', '1..2', '0', '1-9', '11', '8-3', '1.1', '2, 0', '1,2x'])(
    '无效或越界范围 %s 整体拒绝，不生成部分计划', range => {
      expect(() => makeTask(doc(), '中文', range, false)).toThrow('页码')
    }
  )

  test('拒绝临时、非法 ID、无效目标语、未知页数与超限文献', () => {
    expect(() => makeTask({ ...doc(), isTemporary: true }, '中文', '', false)).toThrow()
    expect(() => makeTask({ ...doc(), id: '../not-a-doc' }, '中文', '', false)).toThrow()
    expect(() => makeTask(doc(), 'zh\ncn', '', false)).toThrow()
    for (const count of [null, -1, 0, 1.1, 10001]) expect(() => makeTask(doc(1, count), '中文', '', false)).toThrow()
    expect(makeTask(doc(1, 10000), '中文', '', false).pages).toHaveLength(10000)
  })

  test('失败页和未处理页待续，重试替换旧结果，越界回调不写入，状态由调度器管理', () => {
    const task = makeTask(doc(), '中文', '2-4,6,8', true)
    const failed = settlePage(settlePage(task, 2, 'done'), 3, 'failed')
    const skipped = settlePage(failed, 4, 'skipped')
    expect(task.done).toEqual([])
    expect(pendingPages(skipped)).toEqual([3, 6, 8])
    expect(settlePage(skipped, 1, 'failed')).toBe(skipped)
    const retry = settlePage(skipped, 3, 'done')
    expect(retry.failed).toEqual([])
    expect(retry.done).toEqual([2, 3])
    expect(settlePage(retry, 3, 'done')).toEqual(retry)
    expect(retry.status).toBe('waiting')
  })

  test('识别参考文献后跳过计划剩余页，保留已译页与标题所在页失败', () => {
    const task = makeTask(doc(), '中文', '1,3-5,8', true)
    const update = settlePage(settlePage(task, 5, 'done'), 4, 'failed')
    const result = settlePage(update, 3, 'failed', true)
    expect(result).toMatchObject({ failed: [3], done: [5], skipped: [4, 8] })
    expect(pendingPages(result)).toEqual([1, 3])
  })

  test('只保留仍在正式库且页数匹配的任务，无变化时保留引用', () => {
    const docs = [doc(2), doc(1), doc(3), doc(4)]
    const tasks = docs.map(record => makeTask(record, '中文', '', false))
    expect(reconcileTasks(tasks, [...docs].reverse())).toBe(tasks)
    expect(reconcileTasks(tasks, [doc(1), { ...doc(2), isTemporary: true }, doc(3, 7)])).toEqual([tasks[1]])
  })
})

describe('任务存储与重启', () => {
  test('排队、运行中、失败、完成任务恢复，保留顺序和进度，绝不自行续译', () => {
    const running: TranslationTask = {
      ...makeTask(doc(1), '中文', '2-4,8', true), status: 'running', currentPage: 8,
      done: [2], skipped: [3], failed: [4], message: '模拟服务错误正文'
    }
    const { tasks, raw } = roundTrip([
      makeTask(doc(3), 'English', '', false), running,
      { ...makeTask(doc(2), 'English', '', false), status: 'failed' },
      settlePage(makeTask(doc(4), '中文', '', true), 1, 'done', true)
    ])
    expect(raw).not.toMatch(/合成标题|synthetic\.pdf|模拟服务错误正文|message|currentPage|running/)
    expect(tasks.map(t => t.status)).toEqual(['paused', 'paused', 'failed', 'completed'])
    expect(tasks[1]).toMatchObject({ pages: [2, 3, 4, 8], done: [2], skipped: [3], failed: [4], currentPage: null })
    expect(pendingPages(tasks[1])).toEqual([4, 8])
    expect(tasks[0].documentId).toBe(doc(3).id)
    expect(tasks[1].message).toBeUndefined()
  })

  test('非法行单独丢弃，同一文献仅保留首条，恶意运行标志不生效', () => {
    const task = makeTask(doc(), '中文', '', false)
    const row = JSON.parse(roundTrip([task]).raw)[0] as Record<string, unknown>
    for (const bad of [
      null, [], { ...row, documentId: '../test' }, { ...row, pageCount: -1 }, { ...row, pageCount: 10001 },
      { ...row, language: '' }, { ...row, skipReferences: 0 }, { ...row, stoppedOnError: 1 },
      { ...row, progress: '--------' }, { ...row, progress: 'p' }, { ...row, progress: 'zzzzzzzz' }
    ]) {
      expect(readTasks({ getItem: () => JSON.stringify([bad]) })).toEqual([])
    }
    const forged = { ...row, status: 'running', message: '伪造内容', done: [7] }
    expect(readTasks({ getItem: () => JSON.stringify([null, forged, row]) })).toEqual([{ ...task, status: 'paused' }])
  })

  test('损坏、超限和不可用存储安全降级，写满时上抛给界面', () => {
    for (const raw of [null, '{', '{}', ' '.repeat(600000), JSON.stringify(Array(51).fill({}))]) {
      expect(readTasks({ getItem: () => raw })).toEqual([])
    }
    expect(readTasks({ getItem: () => { throw new Error('读取被禁用') } })).toEqual([])
    expect(() => writeTasks({ setItem: () => { throw new Error('写入配额不足') } }, [])).toThrow('配额不足')
    const task = makeTask(doc(), '中文', '', false)
    expect(() => roundTrip([task, task])).toThrow('重复')
    expect(() => roundTrip([{ ...task, done: [9] }])).toThrow('越界')
    expect(() => roundTrip([{ ...task, done: [3], failed: [3] }])).toThrow('冲突')
    const tasks = Array.from({ length: 51 }, (_, i) => makeTask(doc(i, 10000), '中文', '1,10000', true))
    expect(() => roundTrip(tasks)).toThrow('50')
    expect(roundTrip(tasks.slice(0, 50)).tasks).toHaveLength(50)
  })
})

test('任务页图保留缓存命中并与待处理、失败和跳过区分', () => {
  let task = makeTask(doc(), 'zh-CN', '1-5', false)
  task = settlePage(task, 1, 'done')
  task = settlePage(task, 2, 'cached')
  task = settlePage(task, 3, 'failed')
  task = settlePage(task, 4, 'skipped')
  const saved = roundTrip([task]).tasks[0]
  expect([...taskPageStates(saved).values()]).toEqual(['已译', '缓存', '失败', '跳过', '待译'])
  expect(pendingPages(saved)).toEqual([3, 5])
  expect(taskPageStates({ ...saved, status: 'running', currentPage: 3 }).get(3)).toBe('翻译中')
})
