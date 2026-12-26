import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ExplainMode, QuickTranslateResult, QuickTranslateResultSource } from '../../../../shared/contracts'
import './quick-translate.css'

export interface QuickTranslateAnchorRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface QuickTranslateContainerBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface QuickTranslatePopoverProps {
  visible: boolean
  stage: 'trigger' | 'card'
  mode: 'word' | 'sentence'
  queryText: string
  anchor: QuickTranslateAnchorRect | null
  containerBounds?: QuickTranslateContainerBounds | null
  loading: boolean
  result: QuickTranslateResult | null
  error: string | null
  onExpandTrigger(): void
  onClose(): void
  onRetry(): void
  onOpenSettings(): void
  onExplain(mode: ExplainMode): void
  onAddGlossaryTerm?(input: { source: string; target: string; retranslateAfter?: boolean }): Promise<boolean>
}

const SOURCE_LABELS: Record<QuickTranslateResultSource, string> = {
  glossary: '词库',
  'offline-dict': '离线词典',
  'page-cache': '本页译文',
  'local-cache': '本地缓存',
  bing: 'Bing 翻译',
  mymemory: 'MyMemory',
  google: 'Google 翻译'
}

function pickGlossaryTarget(result: QuickTranslateResult): string {
  if (result.contextMatch?.term?.trim()) {
    return result.contextMatch.term.trim().slice(0, 80)
  }
  const firstDef = result.definitions?.[0]?.meaning
  if (firstDef) {
    const firstGloss = firstDef
      .split(/[,，;；、/]/)
      .map(part => part.replace(/\([^)]*\)|（[^）]*）|<[^>]*>|\[[^\]]*\]/g, '').trim())
      .find(Boolean)
    if (firstGloss) return firstGloss.slice(0, 80)
  }
  return result.translatedText.replace(/\s+/g, ' ').trim().slice(0, 80)
}

export function QuickTranslatePopover({
  visible,
  stage,
  mode,
  queryText,
  anchor,
  containerBounds,
  loading,
  result,
  error,
  onExpandTrigger,
  onClose,
  onRetry,
  onOpenSettings,
  onExplain,
  onAddGlossaryTerm
}: QuickTranslatePopoverProps): React.JSX.Element | null {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const [savingGlossary, setSavingGlossary] = useState(false)
  const [savedGlossary, setSavedGlossary] = useState(false)

  useEffect(() => {
    setCopied(false)
    setSavingGlossary(false)
    setSavedGlossary(false)
  }, [queryText, result?.translatedText, stage])

  useEffect(() => {
    if (!visible) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && rootRef.current?.contains(target)) return
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [visible, onClose])

  useLayoutEffect(() => {
    if (!visible || !anchor) {
      setCoords(null)
      return
    }
    const el = rootRef.current
    const measuredW = el?.offsetWidth || (stage === 'trigger' ? 46 : 344)
    const measuredH = el?.offsetHeight || (stage === 'trigger' ? 28 : 176)
    const vw = window.innerWidth
    const vh = window.innerHeight
    const padX = 12
    const minLeft = Math.max(padX, (containerBounds?.left ?? 0) + padX)
    const maxRight = Math.min(vw - padX, (containerBounds?.right ?? vw) - padX)
    const maxLeft = Math.max(minLeft, maxRight - measuredW)
    const topLimit = Math.max(54, (containerBounds?.top ?? 48) + 8)
    // 底部避让划句批注浮条（.study-companion-dock）和阅读浮胶囊
    const bottomLimit = Math.max(topLimit + 40, Math.min(vh - 134, (containerBounds?.bottom ?? vh) - 126))

    if (stage === 'trigger') {
      const idealLeft = anchor.right - measuredW * 0.5
      const left = Math.max(minLeft, Math.min(maxLeft, idealLeft))
      const aboveTop = anchor.top - measuredH - 8
      const belowTop = anchor.bottom + 8
      const top =
        aboveTop >= topLimit
          ? aboveTop
          : belowTop + measuredH <= bottomLimit
            ? belowTop
            : Math.max(topLimit, Math.min(bottomLimit - measuredH, aboveTop))
      setCoords({ left: Math.round(left), top: Math.round(top) })
      return
    }

    const centerX = (anchor.left + anchor.right) / 2
    const left = Math.max(minLeft, Math.min(maxLeft, centerX - measuredW / 2))
    const aboveTop = anchor.top - measuredH - 10
    const belowTop = anchor.bottom + 10
    let top: number
    if (aboveTop >= topLimit) {
      top = aboveTop
    } else if (belowTop + measuredH <= bottomLimit) {
      top = belowTop
    } else {
      top = Math.max(topLimit, Math.min(bottomLimit - measuredH, belowTop))
    }
    setCoords({ left: Math.round(left), top: Math.round(top) })
  }, [visible, stage, anchor, containerBounds, loading, result, error])

  if (!visible || !anchor) return null

  const style: React.CSSProperties = coords
    ? { left: `${coords.left}px`, top: `${coords.top}px` }
    : { left: `${Math.round(anchor.left)}px`, top: `${Math.max(56, Math.round(anchor.top - 40))}px`, opacity: 0 }

  if (stage === 'trigger') {
    return (
      <div
        ref={rootRef}
        className="quick-translate-trigger-wrap"
        data-quick-translate-ui="true"
        style={style}
        onMouseDown={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
      >
        <button
          type="button"
          className="quick-translate-trigger"
          data-testid="quick-translate-trigger"
          aria-label="展开免 Token 划词翻译"
          title="点击展开免 Token 即时翻译（不消耗大模型额度）"
          onClick={event => {
            event.stopPropagation()
            onExpandTrigger()
          }}
        >
          译
        </button>
      </div>
    )
  }

  const sourceBadge = result
    ? result.offlineOnlyBlocked
      ? '仅本地模式'
      : SOURCE_LABELS[result.source]
    : loading
      ? '即时翻译'
      : '划词翻译'
  const sourceTitle =
    result?.source === 'local-cache' && result.cachedFrom
      ? `来自本地缓存（${SOURCE_LABELS[result.cachedFrom]}）`
      : result?.glossaryScopeLabel
        ? `命中${result.glossaryScopeLabel}`
        : undefined

  const copyPayload = result
    ? result.contextMatch?.term && mode === 'word'
      ? `${result.contextMatch.term}（${result.translatedText}）`
      : result.translatedText
    : ''

  const canSaveGlossary =
    Boolean(onAddGlossaryTerm) &&
    mode === 'word' &&
    Boolean(result) &&
    !result?.offlineOnlyBlocked &&
    result?.source !== 'glossary' &&
    Boolean(result?.translatedText.trim())

  const handleCopy = (): void => {
    if (!copyPayload) return
    const promise = window.paperflow?.copyText
      ? window.paperflow.copyText(copyPayload)
      : navigator.clipboard?.writeText(copyPayload)
    void promise?.then(() => setCopied(true)).catch(() => {})
  }

  const handleAddGlossary = async (): Promise<void> => {
    if (!onAddGlossaryTerm || !result || savingGlossary || savedGlossary) return
    const target = pickGlossaryTarget(result)
    const source = queryText.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!source || !target) return
    setSavingGlossary(true)
    try {
      const ok = await onAddGlossaryTerm({ source, target, retranslateAfter: false })
      if (ok) setSavedGlossary(true)
    } catch {
      // 保存失败由上层提示，避免未捕获 Promise 拒绝
    } finally {
      setSavingGlossary(false)
    }
  }

  return (
    <div
      ref={rootRef}
      className={mode === 'word' ? 'quick-translate-popover quick-translate-popover--word' : 'quick-translate-popover quick-translate-popover--sentence'}
      role="dialog"
      aria-label="划词即时翻译"
      data-testid="quick-translate-popover"
      data-quick-translate-ui="true"
      data-source={result?.source ?? (loading ? 'loading' : 'idle')}
      style={style}
      onMouseDown={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
    >
      <div className="quick-translate__header">
        <div className="quick-translate__title-group">
          <strong className="quick-translate__query" title={queryText}>
            {queryText}
          </strong>
          {result?.phonetic ? (
            <span className="quick-translate__phonetic" data-testid="quick-translate-phonetic">
              /{result.phonetic}/
            </span>
          ) : null}
          {result?.lemma ? (
            <span className="quick-translate__lemma" title={`已自动词形还原自 ${result.lemma}`}>
              原形: {result.lemma}
            </span>
          ) : null}
        </div>
        <div className="quick-translate__header-right">
          <span
            className={`quick-translate__badge quick-translate__badge--${result?.source ?? 'default'}`}
            data-testid="quick-translate-source-badge"
            title={sourceTitle}
          >
            {sourceBadge}
          </span>
          <button
            type="button"
            className="quick-translate__close"
            data-testid="quick-translate-close"
            aria-label="关闭划词翻译"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      {result?.contextMatch ? (
        <div
          className="quick-translate__context"
          data-testid="quick-translate-context-match"
          title={`当前页译文句：${result.contextMatch.sentence}`}
        >
          <span className="quick-translate__context-label">本句译作</span>
          <mark className="quick-translate__context-term">{result.contextMatch.term}</mark>
        </div>
      ) : null}

      <div className="quick-translate__body">
        {loading ? (
          <p className="quick-translate__loading" data-testid="quick-translate-loading">
            正在免 Token 即时翻译…
          </p>
        ) : error ? (
          <div className="quick-translate__error" role="alert" data-testid="quick-translate-error">
            <span>{error}</span>
            <button type="button" className="quick-translate__inline-btn" onClick={onRetry}>
              重试
            </button>
          </div>
        ) : result?.offlineOnlyBlocked ? (
          <div className="quick-translate__offline-hint" data-testid="quick-translate-offline-blocked">
            <p>本地词典未收录此片段，且当前已关闭「外部免费翻译」。</p>
            <button type="button" className="quick-translate__inline-btn" onClick={onOpenSettings}>
              前往设置开启
            </button>
          </div>
        ) : result?.definitions && result.definitions.length > 0 ? (
          <ul className="quick-translate__defs" data-testid="quick-translate-definitions">
            {result.definitions.map((group, idx) => (
              <li key={`${group.pos}-${idx}`} className="quick-translate__def-item">
                {group.pos ? <span className="quick-translate__pos">{group.pos}</span> : null}
                <span className="quick-translate__meaning">{group.meaning}</span>
              </li>
            ))}
          </ul>
        ) : result?.translatedText ? (
          <p className="quick-translate__text" data-testid="quick-translate-text">
            {result.translatedText}
          </p>
        ) : null}
      </div>

      <div className="quick-translate__footer">
        <div className="quick-translate__footer-left">
          {copyPayload ? (
            <button
              type="button"
              className="quick-translate__action-btn"
              data-testid="quick-translate-copy"
              onClick={handleCopy}
            >
              {copied ? '已复制 ✓' : '复制'}
            </button>
          ) : null}
          {canSaveGlossary ? (
            <button
              type="button"
              className="quick-translate__action-btn"
              data-testid="quick-translate-add-glossary"
              disabled={savingGlossary || savedGlossary}
              onClick={() => void handleAddGlossary()}
            >
              {savedGlossary ? '已入词库 ✓' : savingGlossary ? '保存中…' : '+ 加入词库'}
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="quick-translate__action-btn quick-translate__action-btn--ai"
          data-testid="quick-translate-ai-explain"
          onClick={() => {
            onClose()
            onExplain(mode === 'word' ? 'explain' : 'translate')
          }}
        >
          {mode === 'word' ? 'AI 精解' : 'AI 片段精译'}
        </button>
      </div>
    </div>
  )
}
