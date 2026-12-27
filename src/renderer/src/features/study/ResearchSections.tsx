import { useRef, useState } from 'react'
import type { DocumentRecord } from '../../../../shared/contracts'
import {
  buildReview, pageLabel, sourceLabels, verdictLabels,
  type Evidence, type ResearchBook, type ResearchFormat, type Titles
} from '../../../../shared/research'
import { fromAnnotation, fromAnswer, newEntry, type Entry, type ResearchSeed } from './research-tools'

type Sections = {
  book: ResearchBook
  titles: Titles
  update(patch: Partial<ResearchBook>): void
  chooseSources(): void
  edit(entry: Entry): void
  read(entry: Entry): void
  add(documentId: string, dimension: string): void
}

export function PaperSelection({ book, titles, update, documents, activeId }: Pick<Sections, 'book' | 'titles' | 'update'> & {
  documents: DocumentRecord[]; activeId: string | null
}) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(50)
  const selected = new Set(book.sources.map(s => s.documentId))
  const matches = documents.filter(doc => !selected.has(doc.id) &&
    [doc.displayTitle, doc.originalFilename, ...doc.tags].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  function remove(documentId: string, count: number) {
    if (count && !window.confirm('从本主题移除这篇文献及其 ' + count + ' 条证据？已写入笔记和草稿的文字将保留。')) return
    update({ sources: book.sources.filter(s => s.documentId !== documentId) })
  }
  return <>
    <label>研究问题
      <textarea rows={2} maxLength={2000} value={book.question} onChange={e => update({ question: e.target.value })}
        placeholder="你希望通过对照这些文献回答什么问题？" />
    </label>
    <div className="research-columns">
      <section>
        <div className="pf-row">
          <strong>在库文献</strong>
          <input className="pf-grow" aria-label="筛选在库文献" placeholder="搜索标题、文件名或标签" value={query}
            onChange={e => { setQuery(e.target.value); setLimit(50) }} />
        </div>
        <div className="research-list pf-results">
          {matches.slice(0, limit).map(doc => <button key={doc.id} disabled={selected.size >= 50}
            onClick={() => update({ sources: [...book.sources, { documentId: doc.id, cards: [] }] })}>
            <span>＋ {titles.get(doc.id)}</span>
            <small>{doc.id === activeId ? '当前阅读 · ' : ''}{doc.pageCount ?? '?'} 页 {doc.tags.map(tag => '#' + tag).join(' ')}</small>
          </button>)}
          {!matches.length && <small>没有可添加的匹配项。临时 PDF 需要先加入文献库。</small>}
          {matches.length > limit && <button onClick={() => setLimit(n => n + 50)}>再显示 50 篇</button>}
        </div>
      </section>
      <section>
        <strong>已选择 {selected.size} / 50 篇</strong>
        <div className="research-list">
          {book.sources.map((s, i) => <div key={s.documentId} className="pf-row pf-card">
            <div className="pf-grow"><strong>[{i + 1}] {titles.get(s.documentId)}</strong>
              <small>{s.cards.length} 条证据</small></div>
            <button onClick={() => remove(s.documentId, s.cards.length)}>移除</button>
          </div>)}
          {!selected.size && <p className="pf-subtle">选入相关论文后前往对比矩阵。每篇论文占一列，可按相同维度逐项比较。</p>}
        </div>
      </section>
    </div>
  </>
}

export function Comparison({ book, titles, update, chooseSources, add, edit }: Sections) {
  const [dimension, setDimension] = useState('')
  const name = dimension.trim()
  return <>
    <div className="pf-row">
      <button onClick={chooseSources}>选择文献</button>
      <input className="pf-grow" aria-label="新对比维度" maxLength={48} placeholder="添加对比维度，例如随访时长" value={dimension}
        onChange={e => setDimension(e.target.value)} />
      <button disabled={!name || book.dimensions.length >= 30 || book.dimensions.includes(name)}
        onClick={() => { update({ dimensions: [...book.dimensions, name] }); setDimension('') }}>添加维度</button>
    </div>
    <small>点击陈述进行校对。相同指标也请逐篇确认实验条件，空白项不会自动填入。</small>
    {!!book.sources.length && <div className="research-matrix" role="region" aria-label="文献对比表，可横向滚动" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">对比维度</th>{book.sources.map(({ documentId }, i) =>
          <th key={documentId} scope="col">[{i + 1}] {titles.get(documentId)}</th>)}</tr></thead>
        <tbody>{book.dimensions.map(d => {
          const unused = !book.sources.some(s => s.cards.some(c => c.dimension === d))
          return <tr key={d}>
            <th scope="row">{d}
              {unused && book.dimensions.length > 1 && <button aria-label={'移除维度 ' + d}
                onClick={() => update({ dimensions: book.dimensions.filter(item => item !== d) })}>×</button>}
            </th>
            {book.sources.map(({ documentId, cards }) => <td key={documentId}>
              {cards.filter(card => card.dimension === d).map(card => <button className="research-cell" key={card.id}
                onClick={() => edit({ documentId, card })}>
                <span>{card.claim}</span>
                <small data-verdict={card.verdict}>{pageLabel(card)} · {verdictLabels[card.verdict]}</small>
              </button>)}
              <button aria-label={'为' + titles.get(documentId) + '添加' + d + '证据'}
                onClick={() => add(documentId, d)}>＋ 证据</button>
            </td>)}
          </tr>
        })}</tbody>
      </table>
    </div>}
    {!book.sources.length && <p>请先选择文献，每篇文献将显示为一列。</p>}
  </>
}

export function EvidenceList({ book, titles, update, chooseSources, add, edit, read }: Sections) {
  const [filter, setFilter] = useState('')
  const [verdict, setVerdict] = useState('')
  const [source, setSource] = useState('')
  const [limit, setLimit] = useState(30)
  const entries = book.sources.filter(s => !source || s.documentId === source).flatMap(s =>
    s.cards.filter(c => (!verdict || c.verdict === verdict) && (!filter || [titles.get(s.documentId), c.dimension,
      c.quote, c.claim, c.comment].join(' ').toLowerCase().includes(filter.trim().toLowerCase())))
      .map(card => ({ card, documentId: s.documentId })))
  function remove(card: Evidence) {
    if (window.confirm('从主题删除这条证据？手写笔记及现有综述草稿不会自动修改。')) {
      update({ sources: book.sources.map(s => ({ ...s, cards: s.cards.filter(c => c.id !== card.id) })) })
    }
  }
  if (!book.sources.length) return <div className="pf-row">
    <button onClick={chooseSources}>选择文献</button> 从对比矩阵、文献批注或 AI 回答收录证据。
  </div>
  return <>
    <div className="pf-row">
      <input className="pf-grow" aria-label="筛选证据" placeholder="搜索陈述、摘录、维度或评注" value={filter}
        onChange={e => setFilter(e.target.value)} />
      <select aria-label="按文献筛选" className="pf-grow" value={source} onChange={e => setSource(e.target.value)}>
        <option value="">所有文献</option>
        {book.sources.map(s => <option key={s.documentId} value={s.documentId}>{titles.get(s.documentId)}</option>)}
      </select>
      <select aria-label="按核验结果筛选" value={verdict} onChange={e => setVerdict(e.target.value)}>
        <option value="">所有核验状态</option>
        {Object.entries(verdictLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select>
      <button disabled={!source && book.sources.length > 1} onClick={() => add(source || book.sources[0].documentId, book.dimensions[0])}>
        ＋ 新证据
      </button>
    </div>
    <small>找到 {entries.length} 条。选择单篇文献后可以直接添加证据，也可在对比矩阵中按维度添加。</small>
    <div className="research-list">
      {entries.slice(0, limit).map(({ card, documentId }) => <article key={card.id} className="pf-card">
        <div className="pf-row">
          <strong className="pf-grow">{titles.get(documentId)} · {pageLabel(card)}</strong>
          <span>{sourceLabels[card.source]} · {card.dimension}</span>
          <strong data-verdict={card.verdict}>{verdictLabels[card.verdict]}</strong>
        </div>
        <p className="research-text">{card.claim}</p>
        {card.quote && <details><summary>原文摘录</summary><blockquote className="research-text">{card.quote}</blockquote></details>}
        {card.comment && <p className="research-text pf-subtle">{card.comment}</p>}
        <div className="pf-row">
          <button onClick={() => edit({ documentId, card })}>编辑与核验</button>
          <button onClick={() => read({ documentId, card })}>定位原文</button>
          <button onClick={() => remove(card)}>删除证据</button>
        </div>
      </article>)}
      {entries.length > limit && <button onClick={() => setLimit(n => n + 30)}>再显示 30 条</button>}
    </div>
  </>
}

export function SeedPicker({ book, seed, titles, edit, chooseSources }: Pick<Sections, 'book' | 'titles' | 'edit' | 'chooseSources'> & {
  seed: ResearchSeed
}) {
  const answer = useRef<HTMLTextAreaElement>(null)
  const [error, setError] = useState('')
  const dimension = book.dimensions.includes('结果') ? '结果' : book.dimensions[0]
  const [selected, setSelected] = useState('')
  const unavailable = '来源未入库或已在回收站，请先恢复。'
  if (seed.kind === 'annotation') {
    const item = seed.annotation
    return <div className="pf-card">
      <strong>{titles.get(item.documentId) ?? unavailable} · P.{item.pageNumber}</strong>
      <p className="research-text">{item.quoteText}</p>
      <button disabled={!titles.has(item.documentId)} onClick={() => edit(fromAnnotation(item, dimension))}>从批注创建证据</button>
    </div>
  }
  const message = seed.message
  const citations = message.citations ?? []
  function start(index?: number) {
    const area = answer.current
    const claim = (area?.value.slice(area.selectionStart, area.selectionEnd) || message.content).trim()
    if (!claim || claim.length > 12000) return setError('请在回答中选中一段不超过 12000 字的陈述。')
    setError('')
    if (index !== undefined) edit(fromAnswer(message, claim, dimension, index))
    else {
      const entry = newEntry(selected, dimension)
      edit({ ...entry, card: { ...entry.card, claim, source: 'ai' } })
    }
  }
  return <>
    <label>选中一条需要核验的陈述，或使用完整回答
      <textarea ref={answer} readOnly rows={5} value={message.content} />
    </label>
    <small>逐条查看候选引用。保存后会把对应文献加入当前主题，初始状态为待核验。</small>
    {error && <span role="alert">{error}</span>}
    <div className="research-list">
      {citations.map((citation, index) => <div className="pf-card" key={citation.refId + '-' + index}>
        <div className="pf-row">
          <strong className="pf-grow">[{citation.index}] {titles.get(citation.documentId) ?? citation.documentTitle} · P.{citation.pageNumber}</strong>
          {titles.has(citation.documentId)
            ? <button onClick={() => start(index)}>核验这条引用</button> : <small>{unavailable}</small>}
        </div>
        <p className="research-text">{citation.quoteText}</p>
      </div>)}
      {!citations.length && <strong>此回答没有原文引用，请手动查找支持或反驳它的证据。</strong>}
    </div>
    <div className="pf-row">
      <button onClick={chooseSources}>选择文献</button>
      <select className="pf-grow" aria-label="手动核验来源" value={selected} onChange={e => setSelected(e.target.value)}>
        <option value="">从主题中选择其他来源</option>
        {book.sources.map(s => <option key={s.documentId} value={s.documentId}>{titles.get(s.documentId)}</option>)}
      </select>
      <button disabled={!selected} onClick={() => start()}>手动核验陈述</button>
    </div>
  </>
}

export function TopicNotes({ book, titles, update, read }: Sections) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(30)
  const [error, setError] = useState('')
  const entries = book.sources.flatMap(s => s.cards.map(card => ({ documentId: s.documentId, card })))
    .filter(({ card, documentId }) => [card.dimension, card.claim, titles.get(documentId)].join(' ')
      .toLowerCase().includes(filter.trim().toLowerCase()))
  function append({ documentId, card }: Entry) {
    const note = card.claim + '（' + titles.get(documentId) + '，' + pageLabel(card) + '，' + verdictLabels[card.verdict] + '）'
    const notes = [book.notes, note].filter(Boolean).join('\n\n')
    if (notes.length > 80000) return setError('笔记长度超过 80000 字，请先精简。')
    setError('')
    update({ notes })
  }
  return <div className="research-columns">
    <section>
      <input className="pf-command-input" aria-label="查找可引用证据" placeholder="筛选论文、维度或陈述" value={filter}
        onChange={e => setFilter(e.target.value)} />
      <div className="research-list">
        {!entries.length && <small>没有匹配的证据。可从批注或对比矩阵添加。</small>}
        {entries.slice(0, limit).map(entry => <article className="pf-card" key={entry.card.id}>
          <small>{titles.get(entry.documentId)} · {entry.card.dimension} · {pageLabel(entry.card)}</small>
          <p className="research-text">{entry.card.claim}</p>
          <div className="pf-row">
            <strong className="pf-grow" data-verdict={entry.card.verdict}>{verdictLabels[entry.card.verdict]}</strong>
            <button onClick={() => append(entry)}>引用到末尾</button><button onClick={() => read(entry)}>定位原文</button>
          </div>
        </article>)}
        {entries.length > limit && <button onClick={() => setLimit(n => n + 30)}>再显示 30 条</button>}
      </div>
    </section>
    <section>
      <label>跨文献笔记 · {book.notes.length} / 80000
        <textarea rows={14} value={book.notes} maxLength={80000} onChange={e => { setError(''); update({ notes: e.target.value }) }}
          placeholder="梳理相同结论、不同实验条件、冲突点和后续问题。可追加带出处和核验状态的证据。" />
      </label>
      <small>引用保留插入时的内容。修改证据后请复核笔记。</small>
      {error && <span role="alert">{error}</span>}
    </section>
  </div>
}

export function Review({ book, titles, update, exportFile }: Pick<Sections, 'book' | 'titles' | 'update'> & {
  exportFile(format: ResearchFormat): void
}) {
  const [error, setError] = useState('')
  const cards = book.sources.flatMap(s => s.cards)
  const count = cards.filter(c => c.verdict === 'verified').length
  function generate() {
    const draft = buildReview(book, titles)
    if (draft.length > 200000) return setError('提纲超过 20 万字，请拆分主题，或先导出 Excel 查看全部证据。')
    if (book.draft && !window.confirm('使用最新的已核验证据覆盖现有综述草稿？手动编辑的草稿内容会被替换。')) return
    setError('')
    update({ draft })
  }
  return <>
    <div className="pf-row">
      <button onClick={generate}>{book.draft ? '重新生成提纲' : '生成综述提纲'}</button>
      <small className="pf-grow">仅汇总 {count} 条人工核验证据，另有 {cards.length - count} 条未用作结论。按维度分组并附文献和页码。</small>
    </div>
    {error && <span role="alert">{error}</span>}
    <label>可编辑的 Markdown 草稿
      <textarea rows={12} value={book.draft} maxLength={200000}
        onChange={e => update({ draft: e.target.value })} placeholder="在此撰写综述，或先生成带出处的提纲。草稿留空时导出会使用最新提纲。" />
    </label>
    <section className="pf-card">
      <div className="pf-row">
        <strong className="pf-grow">保存主题并导出</strong>
        <button onClick={() => exportFile('md')}>Markdown 全文</button>
        <button onClick={() => exportFile('xlsx')}>Excel 工作簿</button>
        <button onClick={() => exportFile('csv')}>CSV 矩阵</button>
      </div>
      <small>矩阵与证据明细包含所有核验状态。笔记和已编辑草稿不会自动更新，可能保留已移除的来源。导出前请核对编号、页码与原文。</small>
    </section>
  </>
}
