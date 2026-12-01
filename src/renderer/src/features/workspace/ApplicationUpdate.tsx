import { useCallback, useEffect, useState } from 'react'
import type { ApplicationUpdateStatus } from '../../../../shared/contracts'
import { isUpdateNoticeDismissed, readDismissedUpdateVersion, writeDismissedUpdateVersion } from './update-dismissal'

export function useApplicationUpdate() {
  const [status, setStatus] = useState<ApplicationUpdateStatus>()
  const [checking, setChecking] = useState(true)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => readDismissedUpdateVersion())
  const [applying, setApplying] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; failed?: boolean }>()

  const check = useCallback(async (): Promise<void> => {
    setChecking(true)
    setFeedback(undefined)
    try {
      setStatus(await window.paperflow.checkApplicationUpdate())
    } catch {
      setFeedback({ text: '无法检查更新，请重试。', failed: true })
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => { void check() }, [check])

  const dismiss = useCallback((): void => {
    if (status?.status !== 'available') return
    setDismissedVersion(status.latestVersion)
    writeDismissedUpdateVersion(status.latestVersion)
  }, [status])

  const dismissed = isUpdateNoticeDismissed(status, dismissedVersion)

  const apply = async (): Promise<void> => {
    if (applying || checking || status?.status !== 'available') return
    setApplying(true)
    setFeedback(undefined)
    try {
      if (await window.paperflow.applyApplicationUpdate() === 'installing') return
      setFeedback({ text: '已打开官方下载，请使用系统安装工具安装。' })
    } catch (error) {
      setFeedback({
        text: error instanceof Error
          ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
          : '更新失败，请重试。',
        failed: true
      })
    }
    setApplying(false)
  }

  return { status, checking, applying, dismissed, dismiss, feedback, check, apply }
}

type AppUpdate = ReturnType<typeof useApplicationUpdate>

function ApplyUpdateButton({ update }: { update: AppUpdate }): React.JSX.Element | null {
  if (update.status?.status !== 'available') return null
  return (
    <button type="button" className="app-settings__primary" disabled={update.checking || update.applying} onClick={() => void update.apply()}>
      {update.applying ? '正在下载更新…' : update.status.canInstall ? '更新' : '下载安装包'}
    </button>
  )
}

export function ApplicationUpdateSettings({ update }: { update: AppUpdate }): React.JSX.Element {
  const { status, checking, applying, feedback } = update
  return (
    <div className="app-settings__body">
      <div className="app-settings__card">
        <strong>Foliopair{status ? ` v${status.currentVersion}` : ''}</strong>
        <span role="status" className="app-settings__instruction">
          {checking ? '正在检查更新…' : status?.status === 'current' ? '当前已是最新版本。'
            : status?.status === 'available' ? `发现新版 v${status.latestVersion}。`
            : status?.status === 'unsupported' ? '当前运行方式使用独立的更新渠道。'
            : status?.status === 'error' ? status.message : ''}
        </span>
      </div>
      <div className="app-settings__row">
        <button type="button" disabled={checking || applying} onClick={() => void update.check()}>检查更新</button>
        <ApplyUpdateButton update={update} />
      </div>
      {feedback ? (
        <p role={feedback.failed ? 'alert' : 'status'} className={feedback.failed ? 'app-settings__error' : 'app-settings__instruction'}>
          {feedback.text}
        </p>
      ) : null}
    </div>
  )
}

export function ApplicationUpdateNotice({ update }: { update: AppUpdate }): React.JSX.Element | null {
  if (update.dismissed || update.status?.status !== 'available') return null
  return (
    <aside className="application-update-notice" aria-label="软件更新">
      <div className="application-update-notice__header">
        <strong>Foliopair v{update.status.latestVersion} 可更新</strong>
        <button
          type="button"
          className="translation-modal__close"
          aria-label="忽略此版本更新提示"
          disabled={update.applying}
          onClick={update.dismiss}
        >
          ×
        </button>
      </div>
      <ApplyUpdateButton update={update} />
      {update.feedback ? <p role={update.feedback.failed ? 'alert' : 'status'}>{update.feedback.text}</p> : null}
    </aside>
  )
}
