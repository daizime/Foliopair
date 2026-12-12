import { useEffect, useRef, useState } from 'react'
import type { EmbeddedWebTabState } from '../../../../shared/contracts'

export interface EmbeddedWebPaneProps {
  tab: EmbeddedWebTabState
  obstructed: boolean
  insetLeftPx?: number
  insetRightPx?: number
  onNavigate(action: 'back' | 'forward' | 'reload' | 'stop'): void
  onOpenExternal(url: string): void
  onClose(): void
}

export function EmbeddedWebPane({
  tab,
  obstructed,
  insetLeftPx = 0,
  insetRightPx = 0,
  onNavigate,
  onOpenExternal,
  onClose
}: EmbeddedWebPaneProps): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const lastBoundsKeyRef = useRef<string>('')
  const [copyResult, setCopyResult] = useState<{ tabId: string; label: string } | null>(null)

  useEffect(() => {
    if (!copyResult) return
    const timer = window.setTimeout(() => setCopyResult(null), 2000)
    return () => window.clearTimeout(timer)
  }, [copyResult])

  const copyOriginalLink = async (): Promise<void> => {
    try {
      await window.paperflow.copyText(tab.initialUrl)
      setCopyResult({ tabId: tab.id, label: '已复制' })
    } catch {
      setCopyResult({ tabId: tab.id, label: '复制失败' })
    }
  }

  useEffect(() => {
    let rafId: number | null = null

    const syncBounds = (): void => {
      const el = viewportRef.current
      if (!el || obstructed) {
        const key = `${tab.id}:hidden`
        if (lastBoundsKeyRef.current !== key) {
          lastBoundsKeyRef.current = key
          void window.paperflow.setWebTabBounds({ tabId: tab.id, visible: false }).catch(() => {})
        }
        return
      }
      const rect = el.getBoundingClientRect()
      const x = Math.round(rect.left)
      const y = Math.round(rect.top)
      const width = Math.round(rect.width)
      const height = Math.round(rect.height)
      if (width < 10 || height < 10) {
        const key = `${tab.id}:hidden`
        if (lastBoundsKeyRef.current !== key) {
          lastBoundsKeyRef.current = key
          void window.paperflow.setWebTabBounds({ tabId: tab.id, visible: false }).catch(() => {})
        }
        return
      }
      const key = `${tab.id}:${x},${y},${width},${height}`
      if (lastBoundsKeyRef.current === key) return
      lastBoundsKeyRef.current = key
      void window.paperflow
        .setWebTabBounds({
          tabId: tab.id,
          visible: true,
          bounds: { x, y, width, height }
        })
        .catch(() => {})
    }

    const scheduleSync = (): void => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        syncBounds()
      })
    }

    lastBoundsKeyRef.current = ''
    scheduleSync()

    const el = viewportRef.current
    const observer =
      el && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            scheduleSync()
          })
        : null
    if (el && observer) observer.observe(el)

    window.addEventListener('resize', scheduleSync)
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      observer?.disconnect()
      window.removeEventListener('resize', scheduleSync)
    }
  }, [tab.id, obstructed, insetLeftPx, insetRightPx, tab.status, tab.errorMessage])

  useEffect(() => {
    return () => {
      void window.paperflow.setWebTabBounds({ tabId: null, visible: false }).catch(() => {})
    }
  }, [])

  const targetHint = tab.temporary
    ? '完成验证或点击 PDF 后，当前标签将自动切换为双栏阅读'
    : '完成验证或点击 PDF 后，将自动存入左侧文献库并返回原阅读页'

  return (
    <section
      className="embedded-web-pane"
      data-testid="embedded-web-pane"
      data-web-tab-id={tab.id}
      aria-label="主窗口内嵌网页验证区"
      style={{
        paddingLeft: insetLeftPx > 0 ? `${insetLeftPx}px` : undefined,
        paddingRight: insetRightPx > 0 ? `${insetRightPx}px` : undefined
      }}
    >
      <div className="embedded-web-pane__toolbar">
        <div className="embedded-web-pane__nav">
          <button
            type="button"
            className="embedded-web-pane__nav-btn"
            data-testid="web-tab-back-btn"
            aria-label="后退"
            title="后退"
            disabled={!tab.canGoBack}
            onClick={() => onNavigate('back')}
          >
            ←
          </button>
          <button
            type="button"
            className="embedded-web-pane__nav-btn"
            data-testid="web-tab-forward-btn"
            aria-label="前进"
            title="前进"
            disabled={!tab.canGoForward}
            onClick={() => onNavigate('forward')}
          >
            →
          </button>
          <button
            type="button"
            className="embedded-web-pane__nav-btn"
            data-testid="web-tab-reload-btn"
            aria-label={tab.isLoading ? '停止加载' : '刷新网页'}
            title={tab.isLoading ? '停止加载' : '刷新网页'}
            onClick={() => onNavigate(tab.isLoading ? 'stop' : 'reload')}
          >
            {tab.isLoading ? '✕' : '↻'}
          </button>
        </div>

        <div className="embedded-web-pane__url" title={tab.currentUrl}>
          <span className={`embedded-web-pane__status-dot is-${tab.status}`} aria-hidden="true" />
          <span className="embedded-web-pane__url-text">{tab.currentUrl}</span>
          {tab.status === 'downloading' ? (
            <span className="embedded-web-pane__progress" data-testid="web-tab-download-progress">
              正在获取 PDF{typeof tab.downloadProgress === 'number' ? ` ${tab.downloadProgress}%` : '…'}
            </span>
          ) : tab.isLoading ? (
            <span className="embedded-web-pane__progress">加载中…</span>
          ) : null}
        </div>

        <div className="embedded-web-pane__actions">
          <button
            type="button"
            className="embedded-web-pane__action-btn"
            data-testid="web-tab-copy-original-btn"
            title="复制打开验证页时的原始链接"
            aria-live="polite"
            onClick={() => void copyOriginalLink()}
          >
            {copyResult?.tabId === tab.id ? copyResult.label : '复制原链接'}
          </button>
          <button
            type="button"
            className="embedded-web-pane__action-btn"
            data-testid="web-tab-open-external-btn"
            title="在系统默认浏览器中打开此页面"
            onClick={() => onOpenExternal(tab.currentUrl || tab.initialUrl)}
          >
            系统浏览器
          </button>
          <button
            type="button"
            className="embedded-web-pane__action-btn"
            data-testid="web-tab-close-inline-btn"
            title="关闭此内嵌网页标签"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>

      <div className="embedded-web-pane__hint" role="status">
        <span>{targetHint}</span>
        {tab.status === 'error' && tab.errorMessage ? (
          <span className="embedded-web-pane__error" role="alert">
            {tab.errorMessage}
          </span>
        ) : null}
      </div>

      <div
        ref={viewportRef}
        className="embedded-web-pane__viewport"
        data-testid="embedded-web-pane-viewport"
      >
        {obstructed ? (
          <div className="embedded-web-pane__placeholder" data-testid="embedded-web-pane-obstructed">
            <strong>内嵌网页层已临时隐藏以防遮挡弹窗</strong>
            <span>关闭当前弹窗或菜单后将立即无损恢复网页内容。</span>
          </div>
        ) : (
          <div className="embedded-web-pane__placeholder">
            <strong>
              {tab.status === 'downloading'
                ? '正在捕获 PDF 并校验导入…'
                : '正在主窗口隔离沙盒中加载网页…'}
            </strong>
            <span>渲染层保持无外网直连权限；完成人机校验或点击 PDF 链接后自动接管。</span>
          </div>
        )}
      </div>
    </section>
  )
}
