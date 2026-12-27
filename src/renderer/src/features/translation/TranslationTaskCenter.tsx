import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DocumentRecord, UsageStatsSummary } from '../../../../shared/contracts'
import { taskPageStates, makeTask, type TranslationTask } from './task-queue'
import { estimateReferenceCost, formatExactTokens } from './usage-format'
import { recoveryHint } from './translation-error'
import './task-center.css'

interface Props {
  documents: readonly DocumentRecord[]
  selectedId: string | null
  tasks: readonly TranslationTask[]
  engine: string
  language: string
  configured: boolean
  usage: UsageStatsSummary | null
  error: string | null
  concurrency: number
  intervalMs: number
  onConcurrency(n: number): void
  onInterval(n: number): void
  onStart(ids: string[], range: string, skipReferences: boolean): void
  onAction(id: string, action: 'pause' | 'resume' | 'retry' | 'priority' | 'remove' | 'read'): void
  onPage(id: string, page: number): void
  onPauseAll(): void
  onClearCompleted(): void
  onClose(): void
  onSettings(): void
}

const STATUS = {
  running: '翻译中', waiting: '等待中', paused: '已暂停', failed: '未完成', completed: '已完成'
} satisfies Record<TranslationTask['status'], string>

// 只用历史总量估计整批规模。缓存、跳过页和文献密度都可能影响实际开销。
function usageEstimate(usage: UsageStatsSummary | null, pages: number): string {
  if (!usage?.total.translatedPages || !usage.total.totalTokens) return '历史用量不足，暂无法估算'
  const ratio = pages / usage.total.translatedPages
  const tokenEstimate = {
    promptTokens: Math.ceil(usage.total.promptTokens * ratio),
    completionTokens: Math.ceil(usage.total.completionTokens * ratio),
    totalTokens: Math.ceil(usage.total.totalTokens * ratio)
  }
  const { inputPricePer1M, outputPricePer1M } = usage.preferences
  const cost = inputPricePer1M !== null && outputPricePer1M !== null
    ? estimateReferenceCost(tokenEstimate, usage.preferences) : null
  return `按历史均值约 ${formatExactTokens(tokenEstimate.totalTokens)} Token${cost ? '，费用' + cost.text : ''}，仅供参考`
}

function PageMap({ task, onPage }: { task: TranslationTask } & Pick<Props, 'onPage'>) {
  const [open, setOpen] = useState(false)
  const [group, setGroup] = useState(0)
  const marks = useMemo(() => open ? taskPageStates(task) : null, [open, task])
  const groups = Math.ceil(task.pages.length / 60)
  const start = Math.min(group, groups - 1) * 60
  return <details className="task-pages" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>页级进度 · {task.cached?.length ?? 0} 页命中缓存</summary>
    {marks && <>
      {groups > 1 && <select aria-label="进度页组" value={start / 60} onChange={e => setGroup(Number(e.target.value))}>
        {Array.from({ length: groups }, (_, i) => <option key={i} value={i}>
          第 {task.pages[i * 60]} – {task.pages[Math.min(task.pages.length, (i + 1) * 60) - 1]} 页
        </option>)}
      </select>}
      <div className="task-pages__grid">
        {task.pages.slice(start, start + 60).map(n => <button type="button" key={n} data-mark={marks.get(n)}
          aria-label={`第 ${n} 页，${marks.get(n)}，点击阅读`} onClick={() => onPage(task.documentId, n)}>
          {n}<small>{marks.get(n)}</small>
        </button>)}
      </div>
    </>}
  </details>
}

function TaskRow({ task, doc, configured, language, onAction, onPage }: {
  task: TranslationTask
  doc: DocumentRecord
} & Pick<Props, 'configured' | 'language' | 'onAction' | 'onPage'>) {
  const { status, documentId, currentPage } = task
  const finished = task.done.length + task.skipped.length
  const active = status === 'waiting' || status === 'running'
  const changed = task.language !== language
  const failurePages = task.failed.length > 0
    ? `第 ${task.failed.slice(0, 8).join('、')}${task.failed.length > 8 ? '…' : ''} 页失败` : ''
  return (
    <li className="task-center__task" data-testid={`translation-task-${documentId}`} data-status={status}>
      <div className="task-center__row">
        <strong title={doc.originalFilename}>{doc.displayTitle}</strong>
        <span className="task-center__status">{STATUS[status]}</span>
      </div>
      <div className="task-center__meta">
        <span>{task.language}</span>
        <span>已处理 {finished}/{task.pages.length} 页</span>
        {task.skipped.length > 0 && <span>跳过 {task.skipped.length} 页</span>}
        {status === 'running' && currentPage !== null && <span>正在翻译第 {currentPage} 页</span>}
      </div>
      <progress value={finished} max={task.pages.length} aria-label={doc.displayTitle + ' 翻译进度'} />
      <PageMap task={task} onPage={onPage} />
      {failurePages && <p className="task-center__warning">{failurePages}</p>}
      {task.message && <p className="task-center__warning">{task.message}<br />{recoveryHint(task.message)}</p>}
      {changed && status !== 'completed' && (
        <p className="task-center__warning">目标语言已改变，请切回原语言或移除后重新创建任务。</p>
      )}
      <div className="task-center__actions">
        {status === 'waiting' && <button type="button" aria-label="优先" onClick={() => onAction(documentId, 'priority')}>优先</button>}
        {active && <button type="button" aria-label="暂停" onClick={() => onAction(documentId, 'pause')}>暂停</button>}
        {!active && task.failed.length > 0 && (
          <button type="button" disabled={!configured || changed} aria-label="重试"
            onClick={() => onAction(documentId, 'retry')}>只重试失败页 ({task.failed.length})</button>
        )}
        {!active && finished + task.failed.length < task.pages.length && (
          <button type="button" disabled={!configured || changed}
            aria-label="继续"
            onClick={() => onAction(documentId, 'resume')}>继续剩余 {task.pages.length - finished} 页</button>
        )}
        <button type="button" aria-label="阅读" onClick={() => onAction(documentId, 'read')}>阅读</button>
        <button type="button" aria-label="移除" title="移除任务，保留已缓存的译文" onClick={() => onAction(documentId, 'remove')}>移除</button>
      </div>
    </li>
  )
}

export function TranslationTaskCenter({
  documents, selectedId, tasks, engine, language, configured, usage, error,
  concurrency, intervalMs, onConcurrency, onInterval, onStart, onAction, onPage,
  onPauseAll, onClearCompleted, onClose, onSettings
}: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [range, setRange] = useState('')
  const [skipReferences, setSkipReferences] = useState(false)
  const [delay, setDelay] = useState(String(intervalMs))
  useLayoutEffect(() => {
    const dialog = modal.current
    if (!dialog) return
    dialog.showModal()
    return () => dialog.close()
  }, [])

  const library = useMemo(() => documents.filter(doc => !doc.isTemporary), [documents])
  const docs = useMemo(() => new Map(library.map(doc => [doc.id, doc])), [library])
  const queued = useMemo(() => new Set(tasks.map(task => task.documentId)), [tasks])
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return library
    return library.filter(doc => (doc.displayTitle + ' ' + doc.originalFilename).toLowerCase().includes(needle))
  }, [library, query])

  // 只保留尚未提交的选择。开始后移除任务，不能意外再次勾选同一篇文献。
  useLayoutEffect(() => {
    setSelected(prev => {
      const next = new Set([...prev].filter(id => docs.has(id) && !queued.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [docs, queued])

  const plan = useMemo(() => {
    if (selected.size + tasks.length > 50) return { count: 0, issue: '最多保留 50 个任务，请先清理任务列表。' }
    let count = 0
    for (const id of selected) {
      const doc = docs.get(id)
      if (!doc) continue
      try {
        count += makeTask(doc, language, range, skipReferences).pages.length
      } catch (err) {
        return { count: 0, issue: doc.displayTitle + ' · ' + (err instanceof Error ? err.message : '请检查页码范围') }
      }
    }
    return { count, issue: '' }
  }, [docs, selected, tasks.length, language, range, skipReferences])

  const active = tasks.filter(t => t.status === 'running' || t.status === 'waiting').length
  const completed = tasks.filter(t => t.status === 'completed').length
  const delayValid = /^\d+$/.test(delay) && Number(delay) <= 60000
  return (
    <dialog
      ref={modal} className="task-center" role="dialog" aria-label="翻译任务中心"
      onCancel={event => { event.preventDefault(); onClose() }}
      onKeyDown={event => event.stopPropagation()}
    >
      <header className="task-center__header">
        <div>
          <h2>翻译任务中心</h2>
          <p>{configured ? `${engine} · 译为${language}。开始或继续时会将原文发送给当前引擎，可能产生费用。` : '请先配置翻译引擎，再开始或继续翻译。'}</p>
        </div>
        <button type="button" onClick={onSettings}>引擎设置</button>
        <button type="button" className="task-center__close" aria-label="关闭翻译任务中心" onClick={onClose}>×</button>
      </header>
      {error && <p className="task-center__error" role="alert">{error}</p>}
      <div className="task-center__body">
        <section className="task-center__create" aria-label="新建翻译任务">
          <div className="task-center__row">
            <h3>选择文献</h3>
            <button type="button" disabled={!selected.size} onClick={() => setSelected(new Set())}>清空选择</button>
          </div>
          <input type="search" aria-label="搜索文献" placeholder="搜索标题或文件名" value={query} onChange={e => setQuery(e.target.value)} />
          <ul className="task-center__papers">
            {filtered.length === 0 && <li className="task-center__empty">{query ? '没有匹配的文献' : '请先将 PDF 导入文献库'}</li>}
            {filtered.map(doc => {
              const inQueue = queued.has(doc.id)
              return (
                <li key={doc.id}>
                  <label title={doc.originalFilename}>
                    <input type="checkbox" aria-label={'选择 ' + doc.displayTitle} checked={selected.has(doc.id)}
                      disabled={inQueue || !doc.pageCount} onChange={e => {
                        const next = new Set(selected)
                        if (e.target.checked) next.add(doc.id)
                        else next.delete(doc.id)
                        setSelected(next)
                      }} />
                    <span>
                      <strong>{doc.displayTitle}</strong>
                      <small>{doc.originalFilename}</small>
                    </span>
                    <small>{inQueue ? '已有任务' : doc.pageCount ? `${doc.pageCount} 页` : '页数未知'}</small>
                    {doc.id === selectedId && !inQueue && <small>当前</small>}
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="task-center__row">
            <label>页码范围<input type="text" value={range} aria-label="页码范围" placeholder="全部，如 1-5, 8" maxLength={500} onChange={e => setRange(e.target.value)} /></label>
            <label><input type="checkbox" checked={skipReferences} onChange={e => setSkipReferences(e.target.checked)} />跳过参考文献</label>
          </div>
          <div className="task-center__summary" aria-live="polite">
            {plan.issue ? <p className="task-center__warning">{plan.issue}</p> : <>
              <strong>已选 {selected.size} 篇 · {plan.count} 页</strong>
              <p>{skipReferences ? '按页码顺序检测参考文献并停止。' : '优先翻译当前阅读页，仅限所选范围内尚未处理的页。'}</p>
              <p>{plan.count ? usageEstimate(usage, plan.count) : '页码范围适用于每篇文献，留空将翻译全文。'}</p>
            </>}
          </div>
          <button type="button" className="task-center__start" aria-label="开始翻译"
            disabled={!configured || !plan.count || !delayValid}
            onClick={() => onStart([...selected], range, skipReferences)}>开始翻译</button>
        </section>
        <section className="task-center__queue" aria-label="任务列表">
          <div className="task-center__row">
            <h3>任务列表 · {tasks.length}</h3>
            <div className="task-center__actions">
              <button type="button" disabled={!active} onClick={onPauseAll}>全部暂停</button>
              <button type="button" disabled={!completed} onClick={onClearCompleted}>清除已完成</button>
            </div>
          </div>
          <div className="task-center__options">
            <label>并发文献数
              <select aria-label="并发文献数" value={concurrency} onChange={e => onConcurrency(Number(e.target.value))}>
                {[1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label>页间隔（毫秒）
              <input type="number" aria-label="页间隔（毫秒）" value={delay} min={0} max={60000} step={1}
                onChange={e => {
                  const value = e.target.value
                  setDelay(value)
                  if (/^\d+$/.test(value) && Number(value) <= 60000) onInterval(Number(value))
                }}
                onBlur={() => setDelay(String(intervalMs))} />
            </label>
          </div>
          {!delayValid && <p className="task-center__warning">页间隔应为 0 至 60000 的整数。</p>}
          <ul className="task-center__tasks">
            {!tasks.length && <li className="task-center__empty">暂无任务。选择文献并开始翻译后，可在这里查看进度。</li>}
            {tasks.map(task => {
              const doc = docs.get(task.documentId)
              return doc && <TaskRow key={task.documentId} task={task} doc={doc} configured={configured} language={language} onAction={onAction} onPage={onPage} />
            })}
          </ul>
          <p>关闭面板后继续翻译。重启应用后，未完成的任务需手动继续。</p>
        </section>
      </div>
    </dialog>
  )
}
