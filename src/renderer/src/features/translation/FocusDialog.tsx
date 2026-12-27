import { useEffect, useState } from 'react'
import type { DocumentRecord, GlossaryEntry, TranslatedBlockRecord, TranslationBlockInput } from '../../../../shared/contracts'
import type { PaneStudyHandle } from '../reader/SplitPdfPane'
import { ToolDialog } from '../../components/ToolDialog'
import { buildPageTranslationInputs } from './pane-translation-helpers'
import { reviewTranslation } from './review'
import { formatTranslationErrorMessage } from './translation-error'

type Snapshot = {
  page: number
  inputs: TranslationBlockInput[]
  translations: TranslatedBlockRecord[]
  terms: GlossaryEntry[]
  language: string
}

export function FocusDialog({ doc, handle, onSaved, onRead, onClose }: {
  doc: DocumentRecord; handle: PaneStudyHandle; onSaved(page: number, record: TranslatedBlockRecord): void; onRead(page: number): void; onClose(): void
}) {
  const [page, setPage] = useState(() => handle.getPageNumber())
  const [index, setIndex] = useState(0)
  const [data, setData] = useState<Snapshot | null>(null)
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const canLeave = () => !saving && (!dirty || window.confirm('放弃未保存的段落修订？'))
  useEffect(() => {
    let cancelled = false
    setError('')
    setData(null)
    void (async () => {
      const layout = handle.getLayouts().get(page) ?? await handle.analyzePage(page)
      if (cancelled || doc.id !== handle.documentId) return
      const [translations, scope, settings] = await Promise.all([
        window.paperflow.getPageTranslations(doc.id, page),
        window.paperflow.getDocumentTranslationScope(doc.id),
        window.paperflow.getTranslationSettings()
      ])
      if (!cancelled) setData({ page, inputs: buildPageTranslationInputs(layout ?? undefined),
        translations, terms: scope.effectiveGlossary, language: settings.targetLanguage })
    })().catch(err => { if (!cancelled) setError(formatTranslationErrorMessage(err)) })
    return () => { cancelled = true }
  }, [doc.id, page, handle])
  function move(next: number, paragraph: number) {
    if (!canLeave()) return
    setDirty(false)
    setPage(next)
    setIndex(paragraph)
  }
  const block = data?.page === page ? data.inputs[index] : null
  const row = data?.translations.find(t => t.blockId === block?.blockId && t.sourceHash === block?.sourceHash)
  return <ToolDialog title="段落精读与校对" wide unsaved={dirty} onClose={() => { if (canLeave()) onClose() }}>
    <div className="pf-row">
      <strong className="pf-grow">{doc.displayTitle}</strong>
      <button disabled={page <= 1} onClick={() => move(page - 1, 0)}>上一页</button>
      第 {page} / {handle.getPageCount()} 页
      <button disabled={page >= handle.getPageCount()} onClick={() => move(page + 1, 0)}>下一页</button>
      <button onClick={() => { if (canLeave()) onRead(page) }}>在阅读器打开本页</button>
    </div>
    {error ? <p role="alert">{error}</p> : !data || data.page !== page ? <p>正在解析本页…</p> :
      !block ? <p>本页未提取到可精读的文字，请查看原文或切换页面。</p> : <>
        <div className="pf-row">
          <button disabled={!index} onClick={() => move(page, index - 1)}>上一段</button>
          <select aria-label="本页段落" value={index} onChange={e => move(page, Number(e.target.value))}>
            {data.inputs.map((b, i) => <option key={b.blockId} value={i}>{i + 1} / {data.inputs.length} · {b.sourceText.slice(0, 28)}</option>)}
          </select>
          <button disabled={index + 1 >= data.inputs.length} onClick={() => move(page, index + 1)}>下一段</button>
          <small>仅从本机读取，不调用模型</small>
        </div>
        <Proofreader key={page + ':' + block.blockId} id={doc.id} block={block} row={row} data={data}
          dirty={dirty} onDirty={setDirty} saving={saving} onSaving={setSaving}
          onSaved={updated => {
            setData({ ...data, translations: [...data.translations.filter(t => t.blockId !== updated.blockId), updated] })
            onSaved(page, updated)
          }} />
      </>}
  </ToolDialog>
}

function Proofreader({ id, block, row, data, dirty, onDirty, saving, onSaving, onSaved }: {
  id: string; block: TranslationBlockInput; row?: TranslatedBlockRecord; data: Snapshot
  dirty: boolean; onDirty(value: boolean): void; saving: boolean; onSaving(value: boolean): void
  onSaved(updated: TranslatedBlockRecord): void
}) {
  const [text, setText] = useState(row?.translatedText ?? '')
  const [locked, setLocked] = useState(row?.providerSignature === 'manual-locked')
  const [versions, setVersions] = useState<TranslatedBlockRecord[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { page, language, terms } = data
  const check = reviewTranslation(block.sourceText, text, terms)
  useEffect(() => {
    let stale = false
    window.paperflow.translationHistory(id, page, block.blockId).then(rows => {
      if (!stale) setVersions(rows.filter(old => old.sourceHash === block.sourceHash))
    }).catch(() => { if (!stale) setError('无法读取修订历史。') })
    return () => { stale = true }
  }, [id, page, block, row])
  async function save() {
    onSaving(true)
    setError('')
    try {
      const updated = await window.paperflow.updateBlockTranslation({
        documentId: id, pageNumber: page, blockId: block.blockId, sourceHash: block.sourceHash,
        translatedText: text, locked, expectedLanguage: language, expectedUpdatedAt: row?.updatedAt ?? null
      })
      setText(updated.translatedText)
      onDirty(false)
      onSaved(updated)
      setNotice('已保存到本机')
    } catch (err) { setError(formatTranslationErrorMessage(err)) }
    finally { onSaving(false) }
  }
  return <>
    <div className="pf-pair">
      <article className="pf-card"><small>原文</small><p>{block.sourceText}</p></article>
      <label>译文 · {language}
        <textarea aria-label="修订译文" disabled={saving} maxLength={24000} value={text}
          placeholder="本段暂无译文，可在此填写或返回阅读器翻译。" onChange={e => { setText(e.target.value); onDirty(true) }} />
      </label>
    </div>
    {check.terms.length > 0 && <small>本段术语建议 · {check.terms.map(t => t.source + ' → ' + t.target).join('，')}</small>}
    {check.missingTerms.length > 0 && <p>请核对未匹配的术语译法：{check.missingTerms.map(t => t.target).join('、')}</p>}
    {check.checkNumbers && <p>数字或百分比与原文不同，请核对单位和数值。</p>}
    {!check.formulasValid && <p role="alert">公式标记缺失或重复，请按原文保留。</p>}
    <div className="pf-row">
      <label><input type="checkbox" checked={locked} disabled={saving} onChange={e => { setLocked(e.target.checked); onDirty(true) }} /> 锁定此译文，重译时保留</label>
      {dirty && row && <button disabled={saving} onClick={() => {
        setText(row.translatedText)
        setLocked(row.providerSignature === 'manual-locked')
        setError('')
        onDirty(false)
      }}>还原当前译文</button>}
      <button disabled={!dirty || !check.formulasValid || !text.trim() || saving} onClick={() => void save()}>保存修订</button>
      <span role="status">{dirty ? '未保存' : notice}</span>
    </div>
    {error && <p role="alert">{error}</p>}
    <details>
      <summary>修订历史 · {versions.length} 个同源版本（最多保留 20 个）</summary>
      {row && <div className="pf-card"><small>当前保存的译文</small><p>{row.translatedText}</p></div>}
      {versions.map((v, i) => <div key={i} className="pf-card">
        <small>{new Date(v.updatedAt).toLocaleString()} · {v.providerSignature.startsWith('manual-') ? '人工校对' : '引擎译文'}</small>
        <p>{v.translatedText}</p>
        <button disabled={saving} onClick={() => { setText(v.translatedText); onDirty(true) }}>载入此版本，核对后保存</button>
      </div>)}
    </details>
  </>
}
