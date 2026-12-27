import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type {
  ApplicationStorage,
  QuickTranslateExternalProvider,
  QuickTranslateSettings,
  WebPdfSettings
} from '../../../../shared/contracts'
import './application-settings.css'

export type ApplicationSettingsSection = 'storage' | 'web-pdf' | 'quick-translate' | 'shortcuts' | 'updates'

const SECTIONS: { id: ApplicationSettingsSection; label: string }[] = [
  { id: 'storage', label: '数据存储' },
  { id: 'web-pdf', label: '网页与临时阅览' },
  { id: 'quick-translate', label: '划词翻译' },
  { id: 'shortcuts', label: '快捷键' },
  { id: 'updates', label: '软件更新' }
]

function WebPdfStorageSettings({
  temporaryCount,
  onClearTemporaryDocuments
}: {
  temporaryCount: number
  onClearTemporaryDocuments(): Promise<number>
}): React.JSX.Element {
  const [settings, setSettings] = useState<WebPdfSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const bookmarkletAnchorRef = useRef<HTMLAnchorElement | null>(null)

  useEffect(() => {
    let active = true
    void window.paperflow
      .getWebPdfSettings()
      .then(res => {
        if (active) setSettings(res)
      })
      .catch(() => {
        if (active) setError('无法读取网页 PDF 获取配置。')
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const el = bookmarkletAnchorRef.current
    if (!el) return
    if (settings?.bookmarkletCode) {
      el.setAttribute('href', settings.bookmarkletCode)
    } else {
      el.removeAttribute('href')
    }
  }, [settings?.bookmarkletCode])

  const togglePersist = async (persistWebSession: boolean): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const updated = await window.paperflow.saveWebPdfSettings({ persistWebSession })
      setSettings(updated)
      setNotice(
        persistWebSession
          ? '已开启持久认证登录态（后续「直接入库」将优先静默复用登录态，关闭验证页仍自动清理 HTTP 缓存）。'
          : '已关闭持久登录态并立即清空旧认证 Cookie 与缓存。'
      )
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '保存网页抓取配置失败。')
    } finally {
      setBusy(false)
    }
  }

  const clearAuthCache = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await window.paperflow.clearWebFetchSession()
      setNotice('已清空主窗口内嵌验证分区的所有登录 Cookie 与缓存数据。')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '清空网页登录态失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleClearTemp = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const count = await onClearTemporaryDocuments()
      setNotice(`已清理 ${count} 篇临时阅览文件。`)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '清空临时阅览失败。')
    } finally {
      setBusy(false)
    }
  }

  const copyBookmarklet = (): void => {
    if (!settings?.bookmarkletCode) return
    void window.paperflow.copyText(settings.bookmarkletCode)
    setNotice('已复制浏览器一键书签代码，可在 Chrome/Edge 添加为书签 URL。')
  }

  return (
    <div className="app-settings__body">
      <div className="app-settings__card">
        <strong>撞付费墙 / 校网认证内嵌标签页 (`persist:web-fetch`)</strong>
        <label className="app-settings__toggle-row">
          <input
            type="checkbox"
            data-testid="settings-persist-web-session-toggle"
            checked={settings?.persistWebSession ?? true}
            disabled={!settings || busy}
            onChange={event => void togglePersist(event.target.checked)}
          />
          <span>保留大学图书馆 / IEEE / ACM 登录 Cookie（后续「直接入库」自动复用登录态静默下载；关闭验证页仍清理 HTTP 与代码缓存）</span>
        </label>
        <div className="app-settings__row">
          <button
            type="button"
            data-testid="settings-clear-web-session-btn"
            disabled={busy}
            onClick={() => void clearAuthCache()}
          >
            清空登录态与缓存
          </button>
        </div>
      </div>

      <div className="app-settings__card">
        <strong>临时阅览暂存区 (`temp-library/`)</strong>
        <p className="app-settings__instruction">
          当前共有 {temporaryCount} 篇临时阅览 PDF（应用正常退出或重启时会自动清理，不污染正式文献库与备份包）。
        </p>
        <div className="app-settings__row">
          <button
            type="button"
            data-testid="settings-clear-temp-docs-btn"
            disabled={busy || temporaryCount === 0}
            onClick={() => void handleClearTemp()}
          >
            立即清空临时阅览 ({temporaryCount})
          </button>
        </div>
      </div>

      <div className="app-settings__card">
        <strong>免签名浏览器一键送达 (`foliopair://` 协议书签)</strong>
        <p className="app-settings__instruction">
          无需安装或签名浏览器扩展：将下方按钮拖到浏览器书签栏，在任意网页点击即可唤醒本应用并按「先开放直连、403 自动转认证」打开。
        </p>
        <div className="app-settings__row">
          <a
            ref={bookmarkletAnchorRef}
            className="web-pdf-modal__bookmarklet-chip"
            draggable
            onClick={event => {
              event.preventDefault()
              copyBookmarklet()
            }}
          >
            送至 Foliopair
          </a>
          <button
            type="button"
            data-testid="settings-copy-bookmarklet-btn"
            disabled={!settings}
            onClick={copyBookmarklet}
          >
            复制书签代码
          </button>
        </div>
      </div>

      {notice ? <p className="app-settings__instruction" role="status">{notice}</p> : null}
      {error ? <p className="app-settings__error" role="alert">{error}</p> : null}
    </div>
  )
}

function QuickTranslateSettingsPanel({
  initialSettings,
  onSettingsChanged
}: {
  initialSettings?: QuickTranslateSettings | null
  onSettingsChanged?(settings: QuickTranslateSettings): void
}): React.JSX.Element {
  const [settings, setSettings] = useState<QuickTranslateSettings | null>(initialSettings ?? null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (initialSettings) setSettings(initialSettings)
  }, [initialSettings])

  useEffect(() => {
    let active = true
    void window.paperflow
      .getQuickTranslateSettings()
      .then(res => {
        if (!active) return
        setSettings(res)
        onSettingsChanged?.(res)
      })
      .catch(() => {
        if (active) setError('无法读取划词即时翻译配置。')
      })
    return () => {
      active = false
    }
  }, [onSettingsChanged])

  const saveNext = async (
    patch: Partial<{ enabled: boolean; onlineEnabled: boolean; preferredSource: QuickTranslateExternalProvider }>,
    statusMessage: string
  ): Promise<void> => {
    if (!settings || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const updated = await window.paperflow.saveQuickTranslateSettings({
        enabled: patch.enabled ?? settings.enabled,
        onlineEnabled: patch.onlineEnabled ?? settings.onlineEnabled,
        preferredSource: patch.preferredSource ?? settings.preferredSource
      })
      setSettings(updated)
      onSettingsChanged?.(updated)
      setNotice(statusMessage)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '保存划词翻译配置失败。')
    } finally {
      setBusy(false)
    }
  }

  const entryCount = settings?.dictionaryEntryCount ?? 0
  const inflectionCount = settings?.dictionaryInflectionCount ?? 0

  return (
    <div className="app-settings__body">
      <div className="app-settings__card">
        <strong>划选即时翻译（免大模型 Token）</strong>
        <label className="app-settings__toggle-row">
          <input
            type="checkbox"
            data-testid="settings-quick-translate-enabled-toggle"
            checked={settings?.enabled ?? true}
            disabled={!settings || busy}
            onChange={event =>
              void saveNext(
                { enabled: event.target.checked },
                event.target.checked
                  ? '已开启划选即时翻译（划选单词或 1–2 句直接弹出，大段先显示迷你「译」浮标）。'
                  : '已关闭划选即时翻译（划选文本时不再自动弹出翻译小泡，仍可使用底部伴读工具栏）。'
              )
            }
          />
          <span>
            开启划选即时翻译（默认开启）：划选单词或 1–2 句自动弹出紧凑译文小泡，大段选区先出迷你「译」浮标，不消耗 AI 大模型额度。
          </span>
        </label>
        <p className="app-settings__instruction">
          优先级顺序：个人/分类术语词库 → 内置离线英汉词典（若当前页已译，自动高亮「本句译作」）→ 复用本页已译整句 → 本地缓存与外部免费翻译。公式与中文译文自动静默。
        </p>
      </div>

      <div className="app-settings__card">
        <strong>外部免费翻译通道（未译短句与未收录短语）</strong>
        <label className="app-settings__toggle-row">
          <input
            type="checkbox"
            data-testid="settings-quick-translate-online-toggle"
            checked={settings?.onlineEnabled ?? false}
            disabled={!settings || busy || !settings.enabled}
            onChange={event =>
              void saveNext(
                { onlineEnabled: event.target.checked },
                event.target.checked
                  ? '已允许未译短句通过主进程受控请求外部免费翻译通道并本地缓存。'
                  : '已切换为纯本地模式：仅使用术语词库、内置离线词典与本页已译缓存，不发送外部翻译请求。'
              )
            }
          />
          <span>
            允许联网翻译（默认关闭）。开启后，本地未命中的选中文本会自动发送给 Bing、MyMemory 或 Google，失败时可能转给下一家。仅发送选中片段，结果缓存在本机。
          </span>
        </label>
        <div className="app-settings__row">
          <label htmlFor="quick-translate-source-select">外部通道优先顺序</label>
          <select
            id="quick-translate-source-select"
            data-testid="settings-quick-translate-source-select"
            value={settings?.preferredSource ?? 'auto'}
            disabled={!settings || busy || !settings.enabled || !settings.onlineEnabled}
            onChange={event =>
              void saveNext(
                { preferredSource: event.target.value as QuickTranslateExternalProvider },
                '已更新外部免费翻译通道优先级。'
              )
            }
          >
            <option value="auto">自动择优（Bing → MyMemory → Google）</option>
            <option value="bing">Bing 翻译优先</option>
            <option value="mymemory">MyMemory 优先</option>
            <option value="google">Google 翻译优先</option>
          </select>
        </div>
      </div>

      <div className="app-settings__card">
        <strong>随包离线英汉词典（ECDICT · MIT）</strong>
        <p className="app-settings__instruction" data-testid="settings-quick-translate-dict-stats">
          {entryCount > 0
            ? `已内置 ${entryCount.toLocaleString('zh-CN')} 条核心与学术词条，及 ${inflectionCount.toLocaleString('zh-CN')} 条词形还原映射；单次查词完全离线、零网络耗时。`
            : '内置离线词典尚未加载或未检测到词典包。'}
        </p>
      </div>

      {notice ? <p className="app-settings__instruction" role="status">{notice}</p> : null}
      {error ? <p className="app-settings__error" role="alert">{error}</p> : null}
    </div>
  )
}

function StorageSettings(): React.JSX.Element {
  const [storage, setStorage] = useState<ApplicationStorage>()
  const [moving, setMoving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void window.paperflow.getApplicationStorage().then(value => {
      if (active) setStorage(value)
    }).catch(() => {
      if (active) setError('无法读取当前数据目录。')
    })
    return () => { active = false }
  }, [])

  const move = async (): Promise<void> => {
    setError('')
    setMoving(true)
    try {
      if (await window.paperflow.moveApplicationStorage()) return
    } catch (failure) {
      setError(failure instanceof Error
        ? failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
        : '无法迁移数据目录。')
    }
    setMoving(false)
  }

  return (
    <div className="app-settings__body">
      <div className="app-settings__card">
        <strong>当前文献与数据存放位置</strong>
        <div className="app-settings__row">
          <code>{storage?.directory ?? (error ? '读取失败' : '正在读取…')}</code>
          <button type="button" disabled={!storage} onClick={() => {
            void window.paperflow.openApplicationStorage().catch(() => setError('无法打开数据目录。'))
          }}>打开所在目录</button>
        </div>
      </div>
      <p className="app-settings__instruction">
        {storage?.canMove === false
          ? '此启动方式指定了数据目录。'
          : '选择空文件夹后迁移文献、数据库与设置并重启。新文献库加载成功后会清理原目录中的文献和设置。'}
      </p>
      <div className="app-settings__row">
        <button type="button" className="app-settings__primary" disabled={!storage?.canMove || moving} onClick={() => void move()}>
          {moving ? '正在准备迁移…' : '选择新目录并迁移…'}
        </button>
      </div>
      {error ? <p className="app-settings__error" role="alert">{error}</p> : null}
    </div>
  )
}

export function ApplicationSettings({
  section,
  onSelect,
  shortcuts,
  updates,
  temporaryCount = 0,
  onClearTemporaryDocuments,
  quickTranslateSettings,
  onQuickTranslateSettingsChange,
  onClose
}: {
  section: ApplicationSettingsSection
  onSelect(section: ApplicationSettingsSection): void
  shortcuts: ReactNode
  updates: ReactNode
  temporaryCount?: number
  onClearTemporaryDocuments?(): Promise<number>
  quickTranslateSettings?: QuickTranslateSettings | null
  onQuickTranslateSettingsChange?(settings: QuickTranslateSettings): void
  onClose(): void
}): React.JSX.Element {
  const closeButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const opener = document.activeElement
    const dialog = closeButton.current?.closest('[role="dialog"]')
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      // 在移除弹窗时同步归还焦点。用户已在别处操作时，不能中途抢走阅读器的焦点。
      if (opener instanceof HTMLElement && opener.isConnected && dialog?.contains(document.activeElement)) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])

  return (
    <div className="translation-modal-backdrop" role="presentation" onClick={event => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div className="translation-modal app-settings" role="dialog" aria-modal="true" aria-labelledby="app-settings-title">
        <div className="app-settings__header">
          <h2 id="app-settings-title">应用设置</h2>
          <button ref={closeButton} type="button" className="translation-modal__close" aria-label="关闭应用设置" onClick={onClose}>×</button>
        </div>
        <div className="app-settings__layout">
          <nav className="app-settings__nav" aria-label="应用设置分类">
            {SECTIONS.map(item => (
              <button key={item.id} type="button" aria-pressed={item.id === section} onClick={() => onSelect(item.id)}>
                {item.label}
              </button>
            ))}
          </nav>
          <section className="app-settings__section" aria-label={SECTIONS.find(item => item.id === section)?.label}>
            {section === 'storage' ? (
              <StorageSettings />
            ) : section === 'web-pdf' ? (
              <WebPdfStorageSettings
                temporaryCount={temporaryCount}
                onClearTemporaryDocuments={onClearTemporaryDocuments ?? (() => Promise.resolve(0))}
              />
            ) : section === 'quick-translate' ? (
              <QuickTranslateSettingsPanel
                initialSettings={quickTranslateSettings}
                onSettingsChanged={onQuickTranslateSettingsChange}
              />
            ) : section === 'shortcuts' ? (
              shortcuts
            ) : (
              updates
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
