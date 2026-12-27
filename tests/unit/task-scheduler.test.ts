import { describe, expect, test, vi } from 'vitest'
import type { DocumentRecord } from '../../src/shared/contracts'
import { TaskScheduler, type TaskRun } from '../../src/renderer/src/features/translation/task-scheduler'

// 全部为合成文献、内存存储和可控的异步回调，不读取实际文献或调用翻译服务。
const docs: DocumentRecord[] = [1, 2, 3, 4].map(n => ({
  id: '10000000-0000-4000-8000-00000000000' + n, displayTitle: '合成文献 ' + n,
  originalFilename: n + '.pdf', pageCount: 4, byteSize: 1024, importedAt: '2026-01-01T00:00:00Z',
  starred: false, tags: [], folderId: null, readingStatus: 'unread'
}))
const [a, b, c, d] = docs.map(doc => doc.id)

function memory() {
  let contents: string | null = null
  return {
    full: false,
    getItem: () => contents,
    setItem(_key: string, next: string) {
      if (this.full) throw new Error('合成配额不足')
      contents = next
    }
  }
}

function setup(storage = memory()) {
  const attempts: Array<{ task: TaskRun; controller: AbortController; end(): void }> = []
  const cancel = vi.fn((id: string) => {
    for (const run of attempts) if (run.task.documentId === id) run.controller.abort()
  })
  const scheduler = new TaskScheduler(storage, cancel)
  const execute = (task: TaskRun) => new Promise<void>(end => {
    const controller = new AbortController()
    task.bind(controller.signal)
    attempts.push({ task, controller, end })
  })
  scheduler.configure(docs, '中文', execute)
  const order = () => attempts.map(run => run.task.documentId)
  const tasks = () => scheduler.snapshot().tasks
  const finish = async (i: number) => {
    attempts[i].end()
    // 放行该次执行的 finally，让调度器有机会启动下一篇。
    await Promise.resolve()
  }
  return { scheduler, storage, execute, attempts, order, tasks, finish, cancel }
}

describe('翻译任务调度（合成执行器）', () => {
  test('连续译确认相同计划时只续译剩余页，不接管不同范围、语言或参考文献设置', async () => {
    const { scheduler, attempts, finish, tasks, execute } = setup()
    expect(scheduler.start([a], '1-4', true)).toBe(true)
    attempts[0].task.settle(1, 'failed', false)
    attempts[0].task.stop('合成限流', true)
    await finish(0)
    scheduler.action(a, 'retry', [1])
    expect(attempts[1].task.pages).toEqual([1])
    attempts[1].task.settle(1, 'done', false)
    await finish(1)
    expect(scheduler.start([a], '1-3', true)).toBe(false)
    expect(scheduler.start([a], '', false)).toBe(false)
    scheduler.configure(docs, 'English', execute)
    expect(scheduler.start([a], '', true)).toBe(false)
    expect(attempts).toHaveLength(2)
    scheduler.configure(docs, '中文', execute)
    expect(scheduler.start([a], '', true)).toBe(true)
    expect(attempts[2].task.pages).toEqual([2, 3, 4])
    expect(tasks()).toHaveLength(1)
  })

  test('只重试失败页不启动从未处理的页，之后继续才发送剩余页', async () => {
    const { scheduler, attempts, finish, tasks } = setup()
    scheduler.start([a], '', false)
    attempts[0].task.settle(1, 'failed', false)
    await finish(0)
    scheduler.action(a, 'retry', [3])
    expect(attempts).toHaveLength(1)
    scheduler.action(a, 'retry', [1])
    expect(attempts[1].task.pages).toEqual([1])
    attempts[1].task.settle(1, 'done', false)
    await finish(1)
    expect(tasks()[0].status).toBe('paused')
    scheduler.action(a, 'resume')
    expect(attempts[2].task.pages).toEqual([2, 3, 4])
  })

  test('按选择顺序排队，优先项不打断运行项，降低并发后等待名额释放', async () => {
    const { scheduler, order, attempts, finish, tasks } = setup()
    scheduler.setConcurrency(2)
    expect(scheduler.start([a, b, c, d], '1', true)).toBe(true)
    expect(order()).toEqual([a, b])
    scheduler.action(d, 'priority')
    scheduler.setConcurrency(1)
    attempts[0].task.settle(1, 'done', false)
    await finish(0)
    expect(order()).toEqual([a, b])
    attempts[1].task.settle(1, 'done', false)
    await finish(1)
    expect(order()).toEqual([a, b, d])
    attempts[2].task.settle(1, 'done', false)
    await finish(2)
    expect(order()).toEqual([a, b, d, c])
    scheduler.clearCompleted()
    expect(tasks()).toMatchObject([{ documentId: c, status: 'running' }])
  })

  test('页间隔按毫秒生效，暂停立即结束等待并释放定时器', async () => {
    vi.useFakeTimers()
    try {
      const { scheduler, attempts } = setup()
      scheduler.setIntervalMs(250)
      scheduler.setIntervalMs(60001)
      scheduler.start([a], '', false)
      const { task, controller } = attempts[0]
      const elapsed = vi.fn()
      void task.wait(controller.signal).then(elapsed)
      await vi.advanceTimersByTimeAsync(249)
      expect(elapsed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(elapsed).toHaveBeenCalledTimes(1)
      const next = task.wait(controller.signal)
      scheduler.pauseAll()
      expect(controller.signal.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
      await next
    } finally {
      vi.useRealTimers()
    }
  })

  test('中途重启不自动发送，续译仅含待处理及失败页，再次重启保留完成状态', async () => {
    const old = setup()
    old.scheduler.start([a, b], '', true)
    const { task } = old.attempts[0]
    task.settle(1, 'done', false)
    task.settle(2, 'failed', false, '合成失败')
    task.settle(3, 'skipped', false)
    task.begin(4)
    const now = setup(old.storage)
    expect(now.order()).toEqual([])
    expect(now.tasks().map(t => t.status)).toEqual(['paused', 'paused'])
    now.scheduler.action(a, 'resume')
    const retry = now.attempts[0].task
    expect(retry.pages).toEqual([2, 4])
    expect(retry.skipReferences).toBe(true)
    retry.settle(2, 'done', false)
    retry.settle(4, 'done', false)
    await now.finish(0)
    expect(now.order()).toEqual([a])
    expect(setup(now.storage).tasks()[0]).toMatchObject({
      status: 'completed', done: [1, 2, 4], failed: [], skipped: [3]
    })
  })

  test('单页失败后继续下一篇，重试时不包含已译页或跳过的参考文献', async () => {
    const { scheduler, order, attempts, finish, tasks } = setup()
    scheduler.start([a, b], '', true)
    attempts[0].task.settle(1, 'done', false)
    attempts[0].task.settle(2, 'failed', true, '合成失败')
    await finish(0)
    expect(order()).toEqual([a, b])
    expect(tasks()[0]).toMatchObject({ status: 'failed', failed: [2], skipped: [3, 4] })
    scheduler.action(a, 'resume')
    attempts[1].task.settle(1, 'done', true)
    await finish(1)
    expect(attempts[2].task.pages).toEqual([2])
    attempts[2].task.settle(2, 'done', false)
    await finish(2)
    expect(tasks()[0]).toMatchObject({ status: 'completed', failed: [], done: [1, 2] })
  })

  test('服务错误停止整队，取消并行执行且不再启动等待项', async () => {
    const { scheduler, order, attempts, finish, tasks, cancel } = setup()
    scheduler.setConcurrency(2)
    scheduler.start([a, b, c], '', false)
    attempts[0].task.stop('合成鉴权失败', true)
    await finish(0)
    expect(cancel).toHaveBeenCalledWith(b)
    expect(tasks().map(t => t.status)).toEqual(['failed', 'paused', 'paused'])
    await finish(1)
    expect(order()).toEqual([a, b])
  })

  test('暂停后立即继续，旧响应即使迟到也无法覆盖下一次运行或停止其他任务', async () => {
    const { scheduler, attempts, order, tasks, finish } = setup()
    scheduler.start([a], '', false)
    attempts[0].task.settle(1, 'done', false)
    scheduler.action(a, 'pause')
    scheduler.action(a, 'resume')
    expect(order()).toEqual([a, a])
    expect(attempts[1].task.pages).toEqual([2, 3, 4])
    attempts[1].task.begin(2)
    attempts[0].task.begin(4)
    attempts[0].task.settle(2, 'done', true)
    attempts[0].task.stop('合成迟到错误', true)
    await finish(0)
    expect(tasks()[0]).toMatchObject({ status: 'running', done: [1], currentPage: 2, skipped: [] })
    expect(attempts[1].controller.signal.aborted).toBe(false)
  })

  test('文献删除后取消活动任务并从磁盘记录移除，晚到响应不能重建', async () => {
    const { scheduler, attempts, order, tasks, execute, storage, finish } = setup()
    scheduler.start([a, b], '', false)
    scheduler.configure(null, '中文', execute)
    expect(tasks()).toHaveLength(2)
    scheduler.configure(docs.slice(1), '中文', execute)
    expect(attempts[0].controller.signal.aborted).toBe(true)
    expect(order()).toEqual([a, b])
    attempts[0].task.settle(1, 'done', true)
    await finish(0)
    expect(setup(storage).tasks().map(t => t.documentId)).toEqual([b])
  })

  test.each(['English', ''])('目标语言变为 %s 时暂停已运行任务，恢复原语言后仍须显式继续', language => {
    const { scheduler, attempts, order, tasks, execute } = setup()
    scheduler.start([a], '', false)
    attempts[0].task.settle(1, 'done', false)
    scheduler.configure(docs, language, execute)
    expect(attempts[0].controller.signal.aborted).toBe(true)
    expect(tasks()[0].status).toBe('paused')
    scheduler.action(a, 'resume')
    expect(scheduler.snapshot().error).toBeTruthy()
    scheduler.configure(docs, '中文', execute)
    expect(order()).toEqual([a])
    scheduler.action(a, 'resume')
    expect(attempts[1].task.pages).toEqual([2, 3, 4])
  })

  test('初次写入失败不启动，后续进度无法落盘则暂停运行和等待项', () => {
    const { scheduler, storage, order, tasks, attempts } = setup()
    storage.full = true
    expect(scheduler.start([a], '', false)).toBe(false)
    expect(order()).toEqual([])
    expect(tasks()).toEqual([])
    storage.full = false
    scheduler.start([a, b], '', false)
    storage.full = true
    attempts[0].task.settle(1, 'done', false)
    expect(scheduler.snapshot().error).toContain('配额')
    expect(attempts[0].controller.signal.aborted).toBe(true)
    expect(tasks().map(t => t.status)).toEqual(['paused', 'paused'])
    expect(order()).toEqual([a])
  })

  test('首篇同步暴露存储错误时，调度器不得沿用旧等待名单启动第二篇', () => {
    const { scheduler, storage, tasks } = setup()
    const execute = vi.fn(async (task: TaskRun) => {
      storage.full = true
      task.settle(1, 'done', false)
    })
    scheduler.configure(docs, '中文', execute)
    scheduler.setConcurrency(2)
    scheduler.start([a, b], '', false)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(tasks().map(t => t.status)).toEqual(['paused', 'paused'])
  })
})
