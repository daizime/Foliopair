import { useEffect, useRef, useState } from 'react'
import type { DocumentRecord, LibraryFolder } from '../../../../shared/contracts'

export interface TemporaryDocumentBannerProps {
  document: DocumentRecord
  folders: readonly LibraryFolder[]
  defaultFolderId?: string | null
  onPromote(documentId: string, folderId: string | null): Promise<void>
  onDiscard(documentId: string): Promise<void>
}

function extractHostLabel(sourceUrl?: string | null): string {
  if (!sourceUrl) return '网页临时获取'
  try {
    return new URL(sourceUrl).hostname.replace(/^www\./i, '')
  } catch {
    return '网页临时获取'
  }
}

export function TemporaryDocumentBanner({
  document,
  folders,
  defaultFolderId,
  onPromote,
  onDiscard
}: TemporaryDocumentBannerProps): React.JSX.Element {
  const [targetFolderId, setTargetFolderId] = useState<string>('')
  const [busy, setBusy] = useState<'promote' | 'discard' | null>(null)
  const folderInitRef = useRef({ folders, defaultFolderId })
  folderInitRef.current = { folders, defaultFolderId }

  useEffect(() => {
    const { folders: currentFolders, defaultFolderId: currentDefault } = folderInitRef.current
    setTargetFolderId(currentDefault && currentFolders.some(f => f.id === currentDefault) ? currentDefault : '')
    setBusy(null)
  }, [document.id])

  const hostLabel = extractHostLabel(document.sourceUrl)

  const handlePromote = async (): Promise<void> => {
    if (busy) return
    setBusy('promote')
    try {
      await onPromote(document.id, targetFolderId || null)
    } finally {
      setBusy(null)
    }
  }

  const handleDiscard = async (): Promise<void> => {
    if (busy) return
    setBusy('discard')
    try {
      await onDiscard(document.id)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="temp-doc-banner" data-testid="temp-doc-banner" role="region" aria-label="临时阅览提示">
      <div className="temp-doc-banner__info">
        <span className="library-temp-badge">临时阅览</span>
        <span className="temp-doc-banner__source" title={document.sourceUrl ?? undefined}>
          来自 {hostLabel}
        </span>
        <span className="temp-doc-banner__hint">退出应用自动清理 · 收入后保留已生成的译文、批注与 AI 对话</span>
      </div>
      <div className="temp-doc-banner__actions">
        {folders.length > 0 ? (
          <select
            className="temp-doc-banner__folder"
            data-testid="temp-banner-folder-select"
            aria-label="选择收入目标分类"
            value={targetFolderId}
            disabled={busy !== null}
            onChange={event => setTargetFolderId(event.target.value)}
          >
            <option value="">未分类</option>
            {folders.map(folder => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className="temp-doc-banner__promote-btn"
          data-testid="temp-banner-promote-btn"
          disabled={busy !== null}
          onClick={() => void handlePromote()}
        >
          {busy === 'promote' ? '收入中…' : '收入文献库'}
        </button>
        <button
          type="button"
          className="temp-doc-banner__discard-btn"
          data-testid="temp-banner-discard-btn"
          disabled={busy !== null}
          onClick={() => void handleDiscard()}
        >
          {busy === 'discard' ? '移出中…' : '移出'}
        </button>
      </div>
    </div>
  )
}
