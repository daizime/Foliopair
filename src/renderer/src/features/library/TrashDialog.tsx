import { useEffect, useState } from 'react'
import { formatPdfByteSize, type TrashEntry } from '../../../../shared/contracts'
import { ToolDialog } from '../../components/ToolDialog'

export function TrashDialog({ onClose, onChange }: { onClose(): void; onChange(): Promise<void> }) {
  const [items, setItems] = useState<TrashEntry[]>([])
  const [confirm, setConfirm] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  useEffect(() => {
    let active = true
    window.paperflow.listTrash().then(rows => { if (active) setItems(rows) })
      .catch(() => setError('读取回收站失败，请关闭后重试。'))
      .finally(() => setBusy(false))
    return () => { active = false }
  }, [])

  async function change(id: string, purge = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (purge) await window.paperflow.purgeDocument(id)
      else await window.paperflow.restoreDocument(id)
      setItems(rows => rows.filter(item => item.id !== id))
      await onChange()
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重新打开回收站。')
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  return <ToolDialog title="回收站" onClose={onClose}>
    <p>保留本机 PDF、批注、进度、译文和关联证据，不参与检索或备份。永久删除会清除关联证据，主题笔记与综述中已写入的文字仍会保留。</p>
    {error && <p role="alert">{error}</p>}
    {!busy && !error && items.length === 0 && <p className="pf-subtle">回收站为空</p>}
    {busy && <p role="status">处理中…</p>}
    {items.map(item => <section key={item.id} className="pf-card">
      <strong>{item.displayTitle}</strong>
      <small>{new Date(item.removedAt).toLocaleString()} · {formatPdfByteSize(item.byteSize)} · {item.annotationCount} 条批注 · {item.translatedPages} 页译文</small>
      {confirm === item.id ? <div className="pf-row">
        <span role="alert">删除本机副本及关联数据？此操作不可撤销。</span>
        <button disabled={busy} onClick={() => setConfirm(null)}>取消</button>
        <button disabled={busy} className="document-action-danger" onClick={() => void change(item.id, true)}>确认永久删除</button>
      </div> : <div className="pf-row">
        <button disabled={busy} onClick={() => void change(item.id)}>恢复</button>
        <button disabled={busy} onClick={() => setConfirm(item.id)}>永久删除…</button>
      </div>}
    </section>)}
  </ToolDialog>
}
