import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ApplicationStorage } from '../../../../shared/contracts'
import './application-settings.css'

export type ApplicationSettingsSection = 'storage' | 'shortcuts' | 'updates'

const SECTIONS: { id: ApplicationSettingsSection; label: string }[] = [
  { id: 'storage', label: '数据存储' },
  { id: 'shortcuts', label: '快捷键' },
  { id: 'updates', label: '软件更新' }
]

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

export function ApplicationSettings({ section, onSelect, shortcuts, updates, onClose }: {
  section: ApplicationSettingsSection
  onSelect(section: ApplicationSettingsSection): void
  shortcuts: ReactNode
  updates: ReactNode
  onClose(): void
}): React.JSX.Element {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const opener = document.activeElement
    closeButton.current?.focus()
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus() }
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
            {section === 'storage' ? <StorageSettings /> : section === 'shortcuts' ? shortcuts : updates}
          </section>
        </div>
      </div>
    </div>
  )
}
