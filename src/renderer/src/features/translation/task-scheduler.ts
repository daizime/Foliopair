import type { DocumentRecord } from '../../../../shared/contracts'
import { makeTask, pendingPages, readTasks, reconcileTasks, settlePage, writeTasks, type TranslationTask } from './task-queue'

export interface TaskRun {
  documentId: string
  pages: number[]
  skipReferences: boolean
  bind(signal: AbortSignal): void
  wait(signal: AbortSignal): Promise<void>
  begin(page: number): void
  settle(page: number, outcome: 'done' | 'cached' | 'skipped' | 'failed', skipRest: boolean, message?: string): void
  stop(message: string, stopQueue?: boolean): void
}
type Store = Pick<Storage, 'getItem' | 'setItem'>
type Executor = (task: TaskRun) => Promise<void>
type Snapshot = { tasks: TranslationTask[]; error: string | null; intervalMs: number; concurrency: number }
type Lease = { signal?: AbortSignal }

function pause(task: TranslationTask): TranslationTask {
  return task.status === 'running' || task.status === 'waiting'
    ? { ...task, status: 'paused', currentPage: null, retryPages: undefined } : task
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (!ms || signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
  })
}

/** 调度只负责进度和并发。翻译、缓存、用量与取消仍由同一套连续译服务处理。 */
export class TaskScheduler {
  private state: Snapshot
  private readonly active = new Map<string, Lease>()
  private readonly listeners = new Set<() => void>()
  private docs: readonly DocumentRecord[] | null = null
  private language = ''
  private execute?: Executor

  constructor(private readonly storage: Store, private readonly cancel: (id: string) => void) {
    this.state = { tasks: readTasks(storage), error: null, intervalMs: 0, concurrency: 1 }
  }

  snapshot = (): Snapshot => this.state
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  private publish(update: Partial<Snapshot>): void {
    this.state = { ...this.state, ...update }
    this.listeners.forEach(fn => fn())
  }

  private save(tasks: TranslationTask[], enqueue = false): boolean {
    try {
      writeTasks(this.storage, tasks)
      this.publish({ tasks, error: null })
      return true
    } catch (err) {
      // 新任务必须先落盘，执行中写入失败也不允许继续发出付费请求。
      const message = err instanceof Error ? err.message : '无法写入本地存储'
      if (enqueue) this.publish({ error: '任务未添加。' + message })
      else {
        this.publish({ tasks: tasks.map(pause), error: '进度保存失败，已暂停队列。' + message })
        this.cancelLive()
      }
      return false
    }
  }

  private cancelLive(id?: string): void {
    for (const [key, lease] of this.active) {
      if (id && key !== id) continue
      this.active.delete(key)
      if (lease.signal && !lease.signal.aborted) this.cancel(key)
    }
  }

  configure(docs: readonly DocumentRecord[] | null, language: string, execute: Executor): void {
    if (this.language !== language) this.pauseAll()
    this.docs = docs
    this.language = language
    this.execute = execute
    if (!docs) return
    const tasks = reconcileTasks(this.state.tasks, docs)
    if (tasks !== this.state.tasks) {
      for (const id of this.active.keys()) if (!tasks.some(task => task.documentId === id)) this.cancelLive(id)
      this.save(tasks)
    }
    this.pump()
  }

  setConcurrency = (value: number): void => {
    if (!Number.isInteger(value) || value < 1 || value > 3) return
    this.publish({ concurrency: value })
    this.pump()
  }

  setIntervalMs = (value: number): void => {
    if (Number.isInteger(value) && value >= 0 && value <= 60000) this.publish({ intervalMs: value })
  }

  start = (ids: string[], range: string, skipReferences: boolean): boolean => {
    try {
      if (!this.docs || !this.language) throw new Error('请先加载文献库并配置翻译引擎。')
      const unique = new Set(ids)
      if (!unique.size) throw new Error('请选择文献。')
      if (unique.size > 50) throw new Error('一次最多加入 50 篇文献。')
      const keep = this.state.tasks.filter(t => !unique.has(t.documentId) || t.status !== 'completed')
      const additions = [...unique].map(id => {
        const doc = this.docs?.find(d => d.id === id)
        if (!doc) throw new Error('文献已移除，请重新选择。')
        return makeTask(doc, this.language, range, skipReferences)
      })
      const existing = keep.find(t => unique.has(t.documentId))
      if (existing) {
        // 单击原来的连续译按钮即确认继续同一计划，不扩大页码范围或覆盖其他任务。
        const [plan] = additions
        if (additions.length === 1 && (existing.status === 'paused' || existing.status === 'failed') &&
            existing.language === plan.language && existing.skipReferences === plan.skipReferences &&
            existing.pages.length === plan.pages.length && existing.pages.every((p, i) => p === plan.pages[i])) {
          this.action(existing.documentId, 'resume')
          return this.state.error === null
        }
        throw new Error('已有其他未完成任务，请继续或移除原任务。')
      }
      if (!this.save([...keep, ...additions], true)) return false
      this.pump()
      return true
    } catch (err) {
      this.publish({ error: err instanceof Error ? err.message : '无法建立翻译任务。' })
      return false
    }
  }

  pauseAll = (): void => {
    const { tasks } = this.state
    this.cancelLive()
    if (tasks.some(t => pause(t) !== t)) this.save(tasks.map(pause))
  }

  clearCompleted = (): void => {
    this.save(this.state.tasks.filter(t => t.status !== 'completed'))
  }

  action = (id: string, action: 'pause' | 'resume' | 'retry' | 'remove' | 'priority', failedInSession?: number[]): void => {
    const { tasks } = this.state
    const task = tasks.find(t => t.documentId === id)
    if (!task) return
    let next: TranslationTask[]
    if (action === 'remove') {
      this.cancelLive(id)
      next = tasks.filter(t => t !== task)
    } else if (action === 'priority') {
      next = [task, ...tasks.filter(t => t !== task)]
    } else if (action === 'pause') {
      this.cancelLive(id)
      next = tasks.map(t => t === task ? pause(t) : t)
    } else {
      if (!['paused', 'failed'].includes(task.status)) return
      if (!this.docs || !this.language || task.language !== this.language) {
        this.publish({ error: '请先配置原目标语言的引擎，或移除任务后重新添加。' })
        return
      }
      const retryPages = action === 'retry'
        ? task.failed.filter(n => !failedInSession || failedInSession.includes(n)) : undefined
      if (retryPages && !retryPages.length) return
      next = tasks.map(t => t === task ? { ...t, status: 'waiting', retryPages, message: undefined } : t)
    }
    if (this.save(next)) this.pump()
  }

  private pump(): void {
    if (!this.docs || !this.execute || !this.language) return
    for (const t of this.state.tasks) {
      if (this.active.size >= this.state.concurrency) break
      if (t.status !== 'waiting' || this.active.has(t.documentId) || !this.state.tasks.includes(t)) continue
      if (t.language !== this.language) {
        this.pauseAll()
        break
      }
      void this.run(t, this.execute)
    }
  }

  private async run(task: TranslationTask, execute: Executor): Promise<void> {
    const id = task.documentId
    const lease: Lease = {}
    this.active.set(id, lease)
    // 暂停、移除或切换配置后，旧回调不再拥有这个文献的新任务。
    const current = (): boolean => this.active.get(id) === lease
    const update = (change: (task: TranslationTask) => TranslationTask, persist = false): void => {
      if (!current() || lease.signal?.aborted) return
      const tasks = this.state.tasks.map(t => t.documentId === id ? change(t) : t)
      if (persist) this.save(tasks)
      else this.publish({ tasks })
    }
    const pages = task.retryPages ?? pendingPages(task)
    update(t => ({ ...t, status: 'running', currentPage: pages[0] ?? null }))
    let stopped = ''
    let stopQueue = false
    try {
      await execute({
        documentId: id, pages, skipReferences: task.skipReferences,
        bind: signal => { lease.signal = signal },
        wait: signal => delay(this.state.intervalMs, signal),
        begin: page => update(t => ({ ...t, currentPage: page })),
        settle: (page, result, rest, message) => {
          update(t => ({ ...settlePage(t, page, result, rest), message: message ?? t.message }), true)
        },
        stop: (message, all) => { stopped = message; stopQueue = Boolean(all) }
      })
    } catch {
      stopped = '任务中断，请检查文献和翻译设置后重试。'
      stopQueue = true
    } finally {
      if (current()) {
        this.active.delete(id)
        const next = this.state.tasks.map((t): TranslationTask => {
          if (t.documentId !== id) return stopQueue ? pause(t) : t
          const status = !pendingPages(t).length ? 'completed' :
            (stopped || t.failed.length) && !lease.signal?.aborted ? 'failed' : 'paused'
          return { ...t, status, retryPages: undefined, currentPage: null, message: stopped || t.message }
        })
        if (stopQueue) this.cancelLive()
        if (this.save(next)) this.pump()
      }
    }
  }
}
