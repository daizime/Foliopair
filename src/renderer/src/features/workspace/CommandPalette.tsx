import { useEffect, useRef, useState } from 'react'
import type { DocumentRecord, LibrarySearchHit } from '../../../../shared/contracts'
import { ToolDialog } from '../../components/ToolDialog'

export type Command = { title: string; detail: string; run(): void }

export function CommandPalette({ actions, recent, onOpen, onHit, onClose }: {
  actions: Command[]; recent: DocumentRecord[]
  onOpen(id: string): void; onHit(hit: LibrarySearchHit): void; onClose(): void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [hits, setHits] = useState<LibrarySearchHit[]>([])
  const [notice, setNotice] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const term = query.trim().toLowerCase()
  useEffect(() => {
    if (!term) return
    let stale = false
    const timer = window.setTimeout(() => {
      window.paperflow.searchLibrary(term).then(rows => {
        if (!stale) { setHits(rows.slice(0, 40)); setNotice('') }
      }).catch(() => { if (!stale) setNotice('本地检索失败。') })
    }, 160)
    return () => { stale = true; clearTimeout(timer) }
  }, [term, query])
  const items: Command[] = [
    ...actions.filter(action => !term || (action.title + action.detail).toLowerCase().includes(term)),
    ...(term ? hits.map(hit => ({
      title: hit.displayTitle + (hit.pageNumber ? ' · 第 ' + hit.pageNumber + ' 页' : ''),
      detail: hit.snippet, run: () => onHit(hit)
    })) : recent.map(doc => ({ title: doc.displayTitle, detail: '最近阅读', run: () => onOpen(doc.id) })))
  ]
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return <ToolDialog title="命令与本地检索" onClose={onClose}>
    <input data-initial-focus className="pf-command-input" aria-label="查找命令和文献" maxLength={100} value={query}
      placeholder="输入操作、论文标题、标签、批注或译文"
      onChange={e => {
        setQuery(e.target.value); setHits([]); setIndex(0); setNotice(e.target.value.trim() ? '正在检索…' : '')
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || !items.length) return
        if (e.key === 'Enter') { e.preventDefault(); items[index]?.run() }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
        }
      }} />
    <div ref={list} className="pf-results">{items.map((item, i) =>
      <button key={i} aria-current={i === index} onClick={item.run}>
        <strong>{item.title}</strong><small>{item.detail}</small>
      </button>)}</div>
    <small role="status">{notice || (!items.length ? '未找到匹配项' : '↑ ↓ 选择 · Enter 执行 · Esc 关闭')}</small>
  </ToolDialog>
}
