import { useEffect, useMemo, useRef, useState } from 'react'
import type { DocumentRecord } from '../../../../shared/contracts'
import { compareExcerpt, sourceLabels, verdictLabels, type Evidence, type Verdict } from '../../../../shared/research'
import { ToolDialog } from '../../components/ToolDialog'
import { readExcerptPages, reviseCard, validateEntry, type Entry } from './research-tools'

interface Props {
  entry: Entry
  document?: DocumentRecord
  dimensions: string[]
  onSave(entry: Entry, openPage: boolean): Promise<void>
  onClose(): void
}

export function EvidenceEditor({ entry, document: doc, dimensions, onSave, onClose }: Props) {
  const [card, setCard] = useState(entry.card)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const preview = useRef<HTMLTextAreaElement>(null)
  const comparison = useMemo(() => compareExcerpt(card.quote, text ?? ''), [card.quote, text])
  const candidate = { documentId: entry.documentId, card }
  const reason = validateEntry(candidate, doc)
  const canRead = doc?.pageCount && card.page >= 1 && card.endPage >= card.page && card.endPage <= doc.pageCount &&
    Number.isInteger(card.page) && Number.isInteger(card.endPage) && card.endPage - card.page < 64
  useEffect(() => () => request.current?.abort(), [])

  function change(patch: Partial<Evidence>) {
    setError('')
    if (patch.page !== undefined || patch.endPage !== undefined) setText(null)
    setCard(prev => reviseCard(prev, patch))
  }

  function close() {
    if (!saving && (card === entry.card || window.confirm('放弃这条证据尚未保存的修改？'))) onClose()
  }

  async function check() {
    if (reading || !canRead) return
    const controller = new AbortController()
    request.current = controller
    const signal = controller.signal
    setReading(true)
    setError('')
    setText(null)
    try {
      const { loadPdf } = await import('../reader/pdf-session')
      signal.throwIfAborted()
      const bytes = await window.paperflow.readPdfBytes(entry.documentId)
      signal.throwIfAborted()
      const job = loadPdf(bytes)
      try {
        const pages = await readExcerptPages(await job.promise, card.page, card.endPage, signal)
        if (!signal.aborted) setText(pages)
      } finally {
        await job.destroy()
      }
    } catch {
      if (!signal.aborted) setError('无法读取指定页，请检查文献和页码，或直接打开 PDF 人工核对。')
    } finally {
      if (!signal.aborted) setReading(false)
    }
  }

  function useSelection() {
    const el = preview.current
    const selected = el?.value.slice(el.selectionStart, el.selectionEnd).trim()
    if (!selected || selected.length > 64000) return setError('请在下方原文中选择 1 至 64000 字。')
    change({ quote: selected })
  }

  async function save(openPage: boolean) {
    if (reason || saving || reading) return
    setSaving(true)
    try {
      await onSave(candidate, openPage)
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请检查研究主题和可用空间。')
      setSaving(false)
    }
  }

  return <ToolDialog title={'编辑证据 · ' + sourceLabels[card.source]} onClose={close} wide unsaved={card !== entry.card}>
    <fieldset disabled={saving} className="research research-entry" onKeyDown={e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void save(false)
      }
    }}>
      <div className="pf-row">
        <strong className="pf-grow">{doc?.displayTitle || doc?.originalFilename || '文献不可用'}</strong>
        <span className="pf-subtle">{doc?.pageCount ? '共 ' + doc.pageCount + ' 页' : '未知页数'}</span>
        <label>对比维度
          <select value={card.dimension} onChange={e => change({ dimension: e.target.value })}>
            {dimensions.map(d => <option key={d}>{d}</option>)}
          </select>
        </label>
        <label>起始页
          <input type="number" min={1} max={doc?.pageCount ?? undefined} disabled={reading} value={card.page || ''}
            onChange={e => {
              const page = Number(e.target.value)
              change({ page, endPage: card.endPage === card.page ? page : Math.max(card.endPage, page) })
            }} />
        </label>
        <label>结束页
          <input type="number" min={card.page} max={doc?.pageCount ?? undefined} disabled={reading}
            value={card.endPage || ''} onChange={e => change({ endPage: Number(e.target.value) })} />
        </label>
      </div>
      <div className="research-columns">
        <label>结论或待核验陈述
          <textarea rows={5} data-initial-focus value={card.claim} maxLength={12000}
            placeholder="每条记录只写一个可以对照原文的观点。" onChange={e => change({ claim: e.target.value })} />
        </label>
        <label>原文摘录
          <textarea rows={5} value={card.quote} maxLength={64000}
            placeholder="粘贴原文，或从下方选取。不要把 AI 的概括当成原文。" onChange={e => change({ quote: e.target.value })} />
        </label>
      </div>
      <section className="pf-card">
        <div className="pf-row">
          <button type="button" disabled={reading || !canRead} onClick={() => void check()}>
            {reading ? '正在读取…' : '读取本地原文并比对'}
          </button>
          {text && <button type="button" onClick={useSelection}>用选中原文替换摘录</button>}
          <span role="status" className="pf-grow">
            {text === null ? '仅提取指定页文字，不联网。' : !text.trim() ? '未提取到文字，请打开 PDF 人工核对。'
              : comparison === 'match' ? '找到摘录。请结合上下文判断是否支持陈述。'
                : comparison === 'empty' ? '可在下方选择原文作为摘录。' : '未匹配到连续摘录。请检查换行、排版和页码。'}
          </span>
        </div>
        {text && <textarea ref={preview} aria-label="指定页原文" value={text} readOnly rows={6} />}
        <small>比对会折叠空白、大小写与部分字形差异。请人工核对数值、单位和上下文。</small>
      </section>
      <label>评注与判断依据
        <textarea rows={2} value={card.comment} maxLength={8000}
          placeholder="记录实验条件、例外或反例，方便稍后复核。" onChange={e => change({ comment: e.target.value })} />
      </label>
      <div className="pf-row">
        <label>人工核验结果
          <select value={card.verdict} onChange={e => change({ verdict: e.target.value as Verdict })}>
            {Object.entries(verdictLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <small className="pf-grow">改动陈述、摘录或页码后需重新核验。保存证据会同时保存主题。</small>
        <button type="button" onClick={close}>取消</button>
        <button type="button" disabled={!!reason || reading} onClick={() => void save(true)}>保存并读原文</button>
        <button type="button" disabled={!!reason || reading} className="research-primary"
          onClick={() => void save(false)}>{saving ? '保存中…' : '保存证据'}</button>
      </div>
      {(reason || error) && <span role="alert">{error || reason}</span>}
    </fieldset>
  </ToolDialog>
}
