import { useEffect, useMemo, useState } from 'react'
import type { DocumentRecord } from '../../../../shared/contracts'
import type { BookSummary, ResearchBook, ResearchFormat } from '../../../../shared/research'
import { ToolDialog } from '../../components/ToolDialog'
import { EvidenceEditor } from './EvidenceEditor'
import { Comparison, EvidenceList, PaperSelection, Review, SeedPicker, TopicNotes } from './ResearchSections'
import { newBook, newEntry, saveEntry, type Entry, type ResearchSeed } from './research-tools'
import './research.css'

export type { ResearchSeed } from './research-tools'
const sections = {
  seed: '待收录', papers: '文献与问题', matrix: '对比矩阵', evidence: '证据库', notes: '主题笔记', review: '综述与导出'
}
type Section = keyof typeof sections

interface Props {
  documents: DocumentRecord[]
  activeId: string | null
  getPage(): number
  seed?: ResearchSeed
  onRead(id: string, page: number, quote: string): void
  onClose(): void
}

export function ResearchDesk({ documents, activeId, getPage, seed, onRead, onClose }: Props) {
  const papers = useMemo(() => documents.filter(doc => !doc.isTemporary), [documents])
  const byId = useMemo(() => new Map(papers.map(doc => [doc.id, doc])), [papers])
  const titles = useMemo(() => new Map(papers.map(doc => [doc.id, doc.displayTitle || doc.originalFilename])), [papers])
  const [defaultId] = useState(() => !seed && activeId && byId.has(activeId) ? activeId : undefined)
  const [book, setBook] = useState(() => newBook(defaultId))
  const [list, setList] = useState<BookSummary[]>([])
  const [tab, setTab] = useState<Section>(seed ? 'seed' : 'papers')
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [editor, setEditor] = useState<Entry | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let canceled = false
    async function load() {
      const all = await window.paperflow.listResearchBooks()
      const selected = all.length ? await window.paperflow.loadResearchBook(all[0].id) : newBook(defaultId)
      if (!canceled) { setList(all); setBook(selected); setDirty(false) }
    }
    load().catch(() => {
      if (!canceled) setError('无法载入最近的研究主题，请重新加载。')
    }).finally(() => { if (!canceled) setBusy(false) })
    return () => { canceled = true }
  }, [defaultId, reload])

  function canLeave() {
    return !busy && !editor && (!dirty || window.confirm('放弃当前研究主题未保存的修改？'))
  }
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setStatus('')
    setError('')
    try { await action() }
    catch (reason) { setError(reason instanceof Error ? reason.message : '操作失败，请重试。') }
    finally { setBusy(false) }
  }
  function update(patch: Partial<ResearchBook>) {
    setBook(prev => ({ ...prev, ...patch }))
    setDirty(true)
    setStatus('')
    setError('')
  }
  function select(next: ResearchBook) {
    setBook(next)
    setStatus('')
    setError('')
    setDirty(false)
    setTab(seed ? 'seed' : 'papers')
  }
  async function persist(next = book) {
    if (!next.title.trim()) throw new Error('请先填写研究主题名称。')
    if (next.sources.reduce((n, s) => n + s.cards.length, 0) > 1000 || JSON.stringify(next).length > 4_000_000) {
      throw new Error('当前主题过大，请拆分。每个主题最多 1000 条证据。')
    }
    const saved = await window.paperflow.saveResearchBook(next)
    const { id, title, revision } = saved
    setBook(saved)
    setList(prev => [{ id, title, revision }, ...prev.filter(s => s.id !== id)])
    setDirty(false)
    setError('')
    setStatus('已在本机保存')
    return saved
  }
  function remove() {
    if (!book.revision || !window.confirm('永久删除当前主题、全部证据（含回收站中关联的证据）、笔记与草稿？原 PDF 和批注不受影响。')) return
    void run(async () => {
      await window.paperflow.deleteResearchBook(book.id, book.revision)
      setList(prev => prev.filter(s => s.id !== book.id))
      select(newBook(defaultId))
    })
  }
  function exportFile(format: ResearchFormat) {
    void run(async () => {
      const saved = dirty || !book.revision ? await persist() : book
      const result = await window.paperflow.exportResearchBook(saved.id, saved.revision, format)
      setStatus(result.canceled ? '已取消导出' : '已导出 ' + result.fileName)
    })
  }
  const common = {
    book, titles, update, edit: setEditor,
    chooseSources: () => setTab('papers'),
    add(documentId: string, dimension: string) {
      const current = documentId === activeId ? getPage() : 1
      setEditor(newEntry(documentId, dimension, Math.max(1, current)))
    },
    read({ documentId, card }: Entry) {
      void run(async () => {
        if (!byId.has(documentId)) throw new Error('文献不可用，请检查回收站。')
        if (dirty) await persist()
        onRead(documentId, card.page, card.quote)
      })
    }
  }
  return <>
    <ToolDialog title="科研工作台" wide unsaved={dirty} onClose={() => { if (canLeave()) onClose() }}>
      <fieldset className="research" disabled={busy} onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          if (!busy && (dirty || !book.revision)) void run(async () => { await persist() })
        }
      }}>
        <div className="pf-row">
          <select className="research-select" value={book.revision ? book.id : ''} aria-label="切换研究主题"
            onChange={e => {
              const id = e.target.value
              if (id && canLeave()) void run(async () => select(await window.paperflow.loadResearchBook(id)))
            }}>
            {!book.revision && <option value="">未保存的主题</option>}
            {list.map(s => <option value={s.id} key={s.id}>{s.title} · {s.id.slice(0, 6)}</option>)}
          </select>
          <button onClick={() => { if (canLeave()) select(newBook(defaultId)) }}>新建主题</button>
          <input className="pf-grow" aria-label="研究主题名称" maxLength={100} value={book.title}
            onChange={e => update({ title: e.target.value })} />
          <button className="research-primary" disabled={!!book.revision && !dirty}
            onClick={() => void run(async () => { await persist() })}>保存主题</button>
          <button disabled={!book.revision} onClick={remove}>删除主题…</button>
        </div>
        <div className="pf-row">
          <small className="pf-grow" role="status">{busy ? '正在处理…' : dirty ? '有未保存的修改' : status || (book.revision ? '已保存' : '新主题')}
            {' · '}{book.sources.length} 篇文献 · {book.sources.reduce((n, s) => n + s.cards.length, 0)} 条证据</small>
          <small>主题保存在本机数据库，请通过「综述与导出」另存成果。</small>
        </div>
        {error && <div className="pf-row">
          <span role="alert" className="pf-grow">{error}</span>
          <button onClick={() => {
            if (canLeave()) { setBusy(true); setError(''); setReload(n => n + 1) }
          }}>重新加载</button>
        </div>}
        <nav aria-label="科研主题工具" className="pf-row research-tabs">
          {(Object.keys(sections) as Section[]).filter(key => key !== 'seed' || seed).map(key =>
            <button key={key} aria-pressed={key === tab} onClick={() => setTab(key)}>{sections[key]}</button>)}
        </nav>
        {tab === 'seed' && seed && <SeedPicker key={book.id} {...common} seed={seed} />}
        {tab === 'papers' && <PaperSelection key={book.id} {...common} documents={papers} activeId={activeId} />}
        {tab === 'matrix' && <Comparison {...common} />}
        {tab === 'evidence' && <EvidenceList {...common} />}
        {tab === 'notes' && <TopicNotes {...common} />}
        {tab === 'review' && <Review {...common} exportFile={exportFile} />}
      </fieldset>
    </ToolDialog>
    {editor && <EvidenceEditor entry={editor} document={byId.get(editor.documentId)} dimensions={book.dimensions}
      onClose={() => setEditor(null)} onSave={async (entry, openPage) => {
        await persist(saveEntry(book, entry))
        setEditor(null)
        if (openPage) onRead(entry.documentId, entry.card.page, entry.card.quote)
        else if (tab === 'seed') setTab('evidence')
      }} />}
  </>
}
