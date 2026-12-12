import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { DocumentRecord, LibraryFolder, WebPdfSettings } from '../../../../shared/contracts'

export interface WebPdfOpenOutcome {
  ok: boolean
  status?: 'imported' | 'existing' | 'queued-auth' | 'web-tab-opened' | 'canceled' | 'error'
  document?: DocumentRecord
  viaAuthWindow?: boolean
  pendingId?: string
  error?: string
}

export interface WebPdfModalProps {
  open: boolean
  initialUrl?: string
  folders: readonly LibraryFolder[]
  defaultFolderId?: string | null
  onClose(): void
  onSubmitUrl(input: {
    url: string
    temporary: boolean
    folderId?: string | null
    onStatus?: (message: string) => void
  }): Promise<WebPdfOpenOutcome>
}

export function WebPdfModal({
  open,
  initialUrl,
  folders,
  defaultFolderId,
  onClose,
  onSubmitUrl
}: WebPdfModalProps): React.JSX.Element | null {
  const [urlInput, setUrlInput] = useState('')
  const [folderId, setFolderId] = useState<string>('')
  const [submittingMode, setSubmittingMode] = useState<'temp' | 'library' | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [settings, setSettings] = useState<WebPdfSettings | null>(null)
  const [copiedBookmarklet, setCopiedBookmarklet] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const bookmarkletAnchorRef = useRef<HTMLAnchorElement | null>(null)
  const defaultFolderRef = useRef({ folders, defaultFolderId })
  defaultFolderRef.current = { folders, defaultFolderId }

  useEffect(() => {
    if (!open) return
    const { folders: currentFolders, defaultFolderId: currentDefault } = defaultFolderRef.current
    setUrlInput(initialUrl?.trim() ?? '')
    setFolderId(currentDefault && currentFolders.some(f => f.id === currentDefault) ? currentDefault : '')
    setSubmittingMode(null)
    setStatusMessage(null)
    setError(null)
    setCopiedBookmarklet(false)
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      if (initialUrl?.trim()) inputRef.current?.select()
    }, 30)
    void window.paperflow
      .getWebPdfSettings()
      .then(res => setSettings(res))
      .catch(() => {})
    return () => window.clearTimeout(timer)
  }, [open, initialUrl])

  useEffect(() => {
    const el = bookmarkletAnchorRef.current
    if (!el) return
    if (settings?.bookmarkletCode) {
      el.setAttribute('href', settings.bookmarkletCode)
    } else {
      el.removeAttribute('href')
    }
  }, [settings?.bookmarkletCode])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !submittingMode) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, submittingMode, onClose])

  if (!open) return null

  const runOpen = async (temporary: boolean): Promise<void> => {
    const trimmed = urlInput.trim()
    if (!trimmed) {
      setError('请粘贴学术网页链接、PDF 直链、DOI 或 arXiv 编号。')
      inputRef.current?.focus()
      return
    }
    if (submittingMode) return
    setError(null)
    setSubmittingMode(temporary ? 'temp' : 'library')
    setStatusMessage('正在按开放获取直连流式获取（自动校验 %PDF- 文件头）…')
    try {
      const outcome = await onSubmitUrl({
        url: trimmed,
        temporary,
        folderId: temporary ? null : folderId || null,
        onStatus: msg => setStatusMessage(msg)
      })
      if (outcome.ok) {
        onClose()
        return
      }
      if (outcome.status === 'canceled') {
        setStatusMessage('已关闭内嵌验证标签页，本次未完成 PDF 获取。')
      } else {
        setStatusMessage(null)
        setError(outcome.error || '未能从该网页加载 PDF，请检查链接或重试。')
      }
    } catch (err: unknown) {
      setStatusMessage(null)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmittingMode(null)
    }
  }

  const handleSubmitForm = (event: FormEvent): void => {
    event.preventDefault()
    void runOpen(true)
  }

  const handleCopyBookmarklet = (): void => {
    if (!settings?.bookmarkletCode) return
    void window.paperflow.copyText(settings.bookmarkletCode)
    setCopiedBookmarklet(true)
    window.setTimeout(() => setCopiedBookmarklet(false), 1800)
  }

  return (
    <div
      className="translation-modal-backdrop"
      role="presentation"
      onClick={event => {
        if (event.target === event.currentTarget && !submittingMode) onClose()
      }}
    >
      <div
        className="translation-modal web-pdf-modal"
        data-testid="web-pdf-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-pdf-modal-title"
      >
        <div className="translation-modal__header">
          <div>
            <h2 id="web-pdf-modal-title">从网页链接直接加载 PDF</h2>
            <p className="web-pdf-modal__subtitle">
              优先开放获取直连与已保存登录态；「临时阅览」撞 403 将在主窗口内嵌标签页验证，「直接入库」后台写入左侧栏不打断阅读。
            </p>
          </div>
          <button
            type="button"
            className="translation-modal__close"
            aria-label="关闭网页链接弹窗"
            disabled={Boolean(submittingMode)}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <form className="web-pdf-modal__body" onSubmit={handleSubmitForm}>
          <label className="web-pdf-modal__field">
            <span>网页 URL / PDF 直链 / DOI / arXiv 编号</span>
            <input
              ref={inputRef}
              type="text"
              data-testid="web-pdf-url-input"
              aria-label="网页链接或论文标识"
              placeholder="例如 https://arxiv.org/abs/2501.00099、10.1145/... 或出版社页面"
              value={urlInput}
              disabled={Boolean(submittingMode)}
              onChange={event => setUrlInput(event.target.value)}
            />
          </label>

          {folders.length > 0 ? (
            <label className="web-pdf-modal__folder-row">
              <span>若选择「直接入库」，归档至分类：</span>
              <select
                data-testid="web-pdf-folder-select"
                value={folderId}
                disabled={Boolean(submittingMode)}
                onChange={event => setFolderId(event.target.value)}
              >
                <option value="">未分类</option>
                {folders.map(f => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="web-pdf-modal__hint">
            <span>• 临时阅览存放在独立临时区，不污染正式文献库，退出应用自动清空，随时可点「收入文献库」。</span>
            <span>• 全局快捷键提示：在阅读器空白处直接 Ctrl+V 粘贴链接，或从浏览器拖拽网址到窗口也可直开。</span>
          </div>

          {statusMessage ? (
            <div className="web-pdf-modal__status" data-testid="web-pdf-status" role="status">
              {statusMessage}
            </div>
          ) : null}

          {error ? (
            <div className="web-pdf-modal__error" data-testid="web-pdf-error" role="alert">
              {error}
            </div>
          ) : null}

          <div className="web-pdf-modal__actions">
            <button
              type="submit"
              className="web-pdf-modal__btn web-pdf-modal__btn--primary"
              data-testid="web-pdf-open-temp-btn"
              disabled={Boolean(submittingMode)}
            >
              {submittingMode === 'temp' ? '正在打开临时阅览…' : '先临时阅览'}
            </button>
            <button
              type="button"
              className="web-pdf-modal__btn web-pdf-modal__btn--secondary"
              data-testid="web-pdf-open-library-btn"
              disabled={Boolean(submittingMode)}
              onClick={() => void runOpen(false)}
            >
              {submittingMode === 'library' ? '正在直接入库…' : '直接入库'}
            </button>
          </div>

          {settings ? (
            <div className="web-pdf-modal__bookmarklet">
              <div className="web-pdf-modal__bookmarklet-info">
                <strong>浏览器一键书签（免签名免扩展）</strong>
                <span>可将按钮拖至浏览器书签栏，在任意论文网页点击直开 Foliopair（协议 `foliopair://`）。</span>
              </div>
              <div className="web-pdf-modal__bookmarklet-actions">
                <a
                  ref={bookmarkletAnchorRef}
                  className="web-pdf-modal__bookmarklet-chip"
                  draggable
                  title="拖拽此按钮到 Chrome / Edge / Firefox 书签栏"
                  onClick={event => {
                    event.preventDefault()
                    handleCopyBookmarklet()
                  }}
                >
                  送至 Foliopair
                </a>
                <button
                  type="button"
                  data-testid="web-pdf-copy-bookmarklet-btn"
                  onClick={handleCopyBookmarklet}
                >
                  {copiedBookmarklet ? '已复制 ✓' : '复制书签代码'}
                </button>
              </div>
            </div>
          ) : null}
        </form>
      </div>
    </div>
  )
}
