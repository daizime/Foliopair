import { useEffect, useMemo, useState } from 'react'
import type { DocumentRecord, LibraryActivity } from '../../../../shared/contracts'
import { ToolDialog } from '../../components/ToolDialog'
import { COLLECTION_KEY, matchesCollection, parseCollections, presets, type CollectionRule, type Collection } from './smart-collections'

export function SmartCollections({ documents, onOpen, onClose }: {
  documents: DocumentRecord[]; onOpen(id: string): void; onClose(): void
}) {
  const [saved, setSaved] = useState(() => {
    try { return parseCollections(localStorage.getItem(COLLECTION_KEY)) } catch { return [] }
  })
  const [name, setName] = useState('')
  const [rule, setRule] = useState<CollectionRule>({})
  const [error, setError] = useState('')
  const [stats, setStats] = useState<Map<string, LibraryActivity> | null>(null)
  const [limit, setLimit] = useState(50)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let stale = false
    window.paperflow.listLibraryActivity().then(rows => {
      if (!stale) setStats(new Map(rows.map(row => [row.id, row])))
    }).catch(() => { if (!stale) setError('未能读取本地统计，请刷新。') })
    return () => { stale = true }
  }, [documents, refresh])
  const matches = useMemo(() => {
    const now = Date.now()
    return documents.filter(doc => matchesCollection(doc, stats?.get(doc.id), rule, now))
  }, [documents, stats, rule])

  function choose(item: Collection) {
    setName(presets.includes(item) ? '' : item.name)
    setRule(item.rule)
    setLimit(50)
  }
  function persist(next: Collection[]) {
    try {
      localStorage.setItem(COLLECTION_KEY, JSON.stringify(next))
      setSaved(next)
      setError('')
    } catch { setError('无法保存规则，请检查本地存储。') }
  }
  const title = name.trim()
  return <ToolDialog title="智能文献集合" wide onClose={onClose}>
    <div className="pf-row">{[...presets, ...saved].map(item =>
      <button key={item.name} aria-pressed={rule === item.rule} onClick={() => choose(item)}>{item.name}</button>)}</div>
    <div className="pf-card pf-row">
      <select aria-label="阅读状态" value={rule.status ?? ''} onChange={e => setRule({ ...rule, status: e.target.value as CollectionRule['status'] || undefined })}>
        <option value="">全部状态</option><option value="unread">未读</option><option value="reading">在读</option><option value="done">已读</option>
      </select>
      <select aria-label="译文覆盖" value={rule.translation ?? ''} onChange={e => setRule({ ...rule, translation: e.target.value as CollectionRule['translation'] || undefined })}>
        <option value="">全部译文状态</option><option value="none">未翻译</option><option value="some">有译文</option><option value="partial">部分页有译文</option>
      </select>
      <input aria-label="匹配标签" placeholder="精确匹配标签" value={rule.tag ?? ''} maxLength={80} onChange={e => setRule({ ...rule, tag: e.target.value })} />
      {([['starred', '收藏'], ['recent', '七天内新增'], ['notes', '含批注']] as const).map(([key, label]) =>
        <label key={key}><input type="checkbox" checked={!!rule[key]} onChange={e => setRule({ ...rule, [key]: e.target.checked })} /> {label}</label>)}
    </div>
    <div className="pf-row">
      <input aria-label="集合名称" placeholder="给这组条件起名" maxLength={40} value={name} onChange={e => setName(e.target.value)} />
      <button disabled={!title} onClick={() => {
        if (presets.some(item => item.name === title)) return setError('请换一个与预设不同的名称。')
        const next = [...saved.filter(item => item.name !== title), { name: title, rule }]
        if (next.length > 50) return setError('最多保存 50 个自定义集合。')
        persist(next)
      }}>{saved.some(item => item.name === title) ? '更新规则' : '保存规则'}</button>
      {saved.some(item => item.name === title) && <button onClick={() => { persist(saved.filter(item => item.name !== title)); setName('') }}>删除规则</button>}
      <button onClick={() => { setRefresh(n => n + 1); setError('') }}>刷新</button>
    </div>
    <small>同时符合所选条件 · {matches.length} 篇。按当前目标语言的本地译文页数统计，含部分翻译的页面。保存规则不会移动或复制文件。</small>
    {error && <p role="alert">{error}</p>}
    <div className="pf-results">{matches.slice(0, limit).map(doc => {
      const row = stats?.get(doc.id)
      return <button key={doc.id} onClick={() => onOpen(doc.id)}>
        <strong>{doc.displayTitle}</strong>
        <small>{row ? `${row.annotations} 条批注 · ${row.translatedPages}/${doc.pageCount ?? '?'} 页有译文` : '统计读取中'} {doc.tags.map(t => '#' + t).join(' ')}</small>
      </button>
    })}</div>
    {matches.length > limit && <button onClick={() => setLimit(limit + 50)}>再显示 50 篇</button>}
  </ToolDialog>
}
