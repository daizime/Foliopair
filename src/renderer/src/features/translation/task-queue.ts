import { hasControlCharacters, type DocumentRecord } from '../../../../shared/contracts'

export interface TranslationTask {
  documentId: string
  pageCount: number
  language: string
  skipReferences: boolean
  pages: number[]
  done: number[]
  cached?: number[]
  skipped: number[]
  failed: number[]
  status: 'waiting' | 'running' | 'paused' | 'failed' | 'completed'
  currentPage: number | null
  /** 只用于这一次调度，不从磁盘恢复执行意图。 */
  retryPages?: number[]
  message?: string
}

const STORAGE_KEY = 'foliopair:translation-tasks:v1'
const MAX_DOCUMENTS = 50
const MAX_PAGES = 10000
const UUID = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

function validCount(count: unknown): count is number {
  return typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= MAX_PAGES
}

function validLanguage(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 2 && value.length <= 32 &&
    value === value.trim() && !hasControlCharacters(value)
}

// 多篇共用同一范围时，任何一篇越界都应明确提示，不能截短或静默多译一页。
function planPages(range: string, count: number): number[] {
  if (range.length > MAX_PAGES * 5) throw new Error('页码范围过长，请合并相邻页。')
  const text = range.trim().replace(/\s+/g, ' ').replace(/ ?[-~至到] ?/g, '-').replace(/ ?[,，] ?/g, ',')
  if (!text) return Array.from({ length: count }, (_, i) => i + 1)

  // 区间差分可一次去重并按阅读顺序输出，不重复展开互相覆盖的长区间。
  const changes = new Int32Array(count + 2)
  for (const item of text.split(/[, ]/)) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(item)
    if (!match) throw new Error('页码格式无效，请使用 1-5, 8 这样的范围。')
    const start = Number(match[1])
    const end = Number(match[2] ?? match[1])
    if (start < 1 || end < start || end > count) throw new Error('页码范围须按升序填写，且仅限第 1 至 ' + count + ' 页。')
    changes[start]++
    changes[end + 1]--
  }
  const pages: number[] = []
  let coverage = 0
  for (let page = 1; page <= count; page++) {
    coverage += changes[page]
    if (coverage > 0) pages.push(page)
  }
  return pages
}

export function makeTask(doc: DocumentRecord, language: string, range: string, skipReferences: boolean): TranslationTask {
  if (doc.isTemporary || !UUID.test(doc.id)) throw new Error('请先将文献加入正式文献库。')
  if (!validCount(doc.pageCount)) throw new Error('任务中心仅支持页数已知且不超过 10000 页的文献。')
  if (!validLanguage(language)) throw new Error('请先设置有效的目标语言。')
  return {
    documentId: doc.id, pageCount: doc.pageCount, language, skipReferences,
    pages: planPages(range, doc.pageCount), done: [], skipped: [], failed: [],
    status: 'waiting', currentPage: null
  }
}

export function pendingPages(task: TranslationTask): number[] {
  const finished = new Set([...task.done, ...task.skipped])
  return task.pages.filter(page => !finished.has(page))
}

export type ReadingPage = { documentId: string; page: number }

/**
 * 在本次获准的待译页中选取下一页。只改执行顺序，不改持久化范围，也不重复已处理的页。
 * 需要检测参考文献边界时必须保持顺序，否则会提前发送可能应跳过的内容。
 */
export function nextTaskPage(documentId: string, pages: readonly number[], skipReferences: boolean) {
  const pending = new Set(pages)
  const order = pending.values()
  return (active: ReadingPage | null) => {
    if (!skipReferences && active?.documentId === documentId && pending.delete(active.page)) return active.page
    const page = order.next().value
    if (page !== undefined) pending.delete(page)
    return page
  }
}

export function settlePage(
  task: TranslationTask,
  page: number,
  outcome: 'done' | 'cached' | 'skipped' | 'failed',
  skipRest = false
): TranslationTask {
  if (!task.pages.includes(page)) return task
  const done = new Set(task.done)
  const cached = new Set(task.cached)
  const skipped = new Set(task.skipped)
  const failed = new Set(task.failed)
  done.delete(page)
  skipped.delete(page)
  failed.delete(page)
  cached.delete(page)
  if (outcome === 'cached') cached.add(page)
  if (outcome === 'done' || outcome === 'cached') done.add(page)
  else if (outcome === 'skipped') skipped.add(page)
  else failed.add(page)

  if (skipRest) {
    for (const next of task.pages) {
      if (next <= page || done.has(next)) continue
      failed.delete(next)
      skipped.add(next)
    }
  }
  return {
    ...task,
    done: task.pages.filter(n => done.has(n)),
    cached: task.pages.filter(n => cached.has(n)),
    skipped: task.pages.filter(n => skipped.has(n)),
    failed: task.pages.filter(n => failed.has(n))
  }
}

export function reconcileTasks(tasks: TranslationTask[], docs: readonly DocumentRecord[]): TranslationTask[] {
  const counts = new Map(docs.filter(doc => !doc.isTemporary).map(doc => [doc.id, doc.pageCount]))
  const valid = tasks.filter(task => counts.get(task.documentId) === task.pageCount)
  return valid.length === tasks.length ? tasks : valid
}

// 每页仅占一个字符。未选、待处理、完成、缓存、跳过和失败分别对应 -、p、d、c、s、f。
// 不写入正文、凭据、引擎配置或可能包含服务响应的错误消息。
export function writeTasks(storage: Pick<Storage, 'setItem'>, tasks: TranslationTask[]): void {
  if (tasks.length > MAX_DOCUMENTS) throw new Error('任务中心最多保留 50 篇文献，请先清理已完成的任务。')
  const ids = new Set<string>()
  const rows = tasks.map(task => {
    const { documentId, pageCount, language, skipReferences } = task
    if (!UUID.test(documentId) || ids.has(documentId) || !validCount(pageCount) || !validLanguage(language) ||
        typeof skipReferences !== 'boolean' || !task.pages.length) throw new Error('无法保存无效或重复的文献任务。')
    ids.add(documentId)
    const marks = Array<string>(pageCount).fill('-')
    const mark = (pages: number[], value: string, expected: string): void => {
      for (const page of pages) {
        if (!Number.isInteger(page) || marks[page - 1] !== expected) throw new Error('无法保存冲突或越界的页码。')
        marks[page - 1] = value
      }
    }
    mark(task.pages, 'p', '-')
    mark(task.done, 'd', 'p')
    mark(task.cached ?? [], 'c', 'd')
    mark(task.skipped, 's', 'p')
    mark(task.failed, 'f', 'p')
    return { documentId, pageCount, language, skipReferences, progress: marks.join(''), stoppedOnError: task.status === 'failed' }
  })
  storage.setItem(STORAGE_KEY, JSON.stringify(rows))
}

function restoreTask(raw: unknown): TranslationTask | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { documentId, pageCount, language, skipReferences, progress, stoppedOnError } = raw as Record<string, unknown>
  if (typeof documentId !== 'string' || !UUID.test(documentId) || !validCount(pageCount) ||
      !validLanguage(language) || typeof skipReferences !== 'boolean' || typeof stoppedOnError !== 'boolean' ||
      typeof progress !== 'string' || progress.length !== pageCount || !/^[-pdcsf]+$/.test(progress)) return null

  const task: TranslationTask = {
    documentId, pageCount, language, skipReferences, pages: [], done: [], skipped: [], failed: [],
    currentPage: null, status: 'paused'
  }
  for (let i = 0; i < progress.length; i++) {
    if (progress[i] === '-') continue
    task.pages.push(i + 1)
    if (progress[i] === 'd' || progress[i] === 'c') task.done.push(i + 1)
    if (progress[i] === 'c') (task.cached ??= []).push(i + 1)
    if (progress[i] === 's') task.skipped.push(i + 1)
    if (progress[i] === 'f') task.failed.push(i + 1)
  }
  if (!task.pages.length) return null
  // 不信任磁盘中的运行状态。崩溃时正在处理的页仍待处理，须由用户显式继续。
  if (task.done.length + task.skipped.length === task.pages.length) task.status = 'completed'
  else if (stoppedOnError) task.status = 'failed'
  return task
}

export function readTasks(storage: Pick<Storage, 'getItem'>): TranslationTask[] {
  try {
    const text = storage.getItem(STORAGE_KEY)
    if (!text || text.length > MAX_DOCUMENTS * (MAX_PAGES + 512)) return []
    const rows: unknown = JSON.parse(text)
    if (!Array.isArray(rows) || rows.length > MAX_DOCUMENTS) return []
    const tasks = new Map<string, TranslationTask>()
    for (const row of rows) {
      const task = restoreTask(row)
      if (task && !tasks.has(task.documentId)) tasks.set(task.documentId, task)
    }
    return [...tasks.values()]
  } catch {
    return []
  }
}

export function taskPageStates(task: TranslationTask) {
  const states = new Map(task.pages.map(page => [page, '待译']))
  for (const n of task.done) states.set(n, '已译')
  for (const n of task.cached ?? []) states.set(n, '缓存')
  for (const n of task.skipped) states.set(n, '跳过')
  for (const n of task.failed) states.set(n, '失败')
  if (task.currentPage !== null && task.status === 'running') states.set(task.currentPage, '翻译中')
  return states
}
