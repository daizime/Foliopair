import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  CliPreset,
  DetectedLocalAiClient,
  ProviderBalanceSnapshot,
  TranslationProviderType,
  TranslationSettings
} from '../../../../shared/contracts'
import {
  ENGINE_CARDS,
  computePickerCardVisuals,
  getEngineCardMeta,
  inferEngineCardId,
  type EngineCardId,
  type EngineCardMeta,
  type PickerCardVisuals
} from './engine-cards'
import { currencySymbol } from './usage-format'

function EngineBrandIcon({ cardId }: { cardId: EngineCardId }): React.JSX.Element {
  switch (cardId) {
    case 'api-deepseek':
      return (
        <span className="engine-brand-tile engine-brand-tile--deepseek" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M4.5 14.5c2.1-4.8 6.4-7.4 11.4-6.9 1.6.15 2.9.8 3.6 1.7-1.7.3-2.9 1.2-3.6 2.5 1.1.4 2.1 1.2 2.6 2.4-2.1 1.7-4.7 2.5-7.6 2.4-2.7-.1-4.9-.8-6.4-2.1Z"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinejoin="round"
            />
            <circle cx="13.5" cy="11.2" r="1.05" fill="currentColor" />
          </svg>
        </span>
      )
    case 'api-openai':
      return (
        <span className="engine-brand-tile engine-brand-tile--openai" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M12 4.8v14.4M5.8 8.4l12.4 7.2M18.2 8.4L5.8 15.6"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
          </svg>
        </span>
      )
    case 'api-ollama':
      return (
        <span className="engine-brand-tile engine-brand-tile--ollama" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M8.5 9.2V5.8c0-.7.7-1.1 1.3-.7l1.8 1.2h.8l1.8-1.2c.6-.4 1.3 0 1.3.7v3.4a5.2 5.2 0 0 1 1.8 3.9c0 3.1-2.4 5.4-5.3 5.4s-5.3-2.3-5.3-5.4c0-1.5.7-2.9 1.8-3.9Z"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <circle cx="10.2" cy="12.6" r="0.9" fill="currentColor" />
            <circle cx="13.8" cy="12.6" r="0.9" fill="currentColor" />
          </svg>
        </span>
      )
    case 'api-custom':
      return (
        <span className="engine-brand-tile engine-brand-tile--custom" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M8.5 6.5c-1.4 0-2 .8-2 2v1.8c0 .9-.6 1.4-1.4 1.7.8.3 1.4.8 1.4 1.7v1.8c0 1.2.6 2 2 2M15.5 6.5c1.4 0 2 .8 2 2v1.8c0 .9.6 1.4 1.4 1.7-.8.3-1.4.8-1.4 1.7v1.8c0 1.2-.6 2-2 2"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="12" cy="12" r="1.25" fill="currentColor" />
          </svg>
        </span>
      )
    case 'cli-codex':
      return (
        <span className="engine-brand-tile engine-brand-tile--codex" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <rect x="4" y="5.5" width="16" height="13" rx="3" stroke="currentColor" strokeWidth="1.6" />
            <path
              d="M8 9.8l2.8 2.2L8 14.2M12.5 14.5H16"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )
    case 'cli-gemini':
      return (
        <span className="engine-brand-tile engine-brand-tile--gemini" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M12 4.2c.6 4.1 3.7 7.2 7.8 7.8-4.1.6-7.2 3.7-7.8 7.8-.6-4.1-3.7-7.2-7.8-7.8 4.1-.6 7.2-3.7 7.8-7.8Z"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )
    case 'cli-custom':
      return (
        <span className="engine-brand-tile engine-brand-tile--cli-custom" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M5 7.5l4.2 4.5L5 16.5M11.5 16.5H19"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      )
  }
}

function ChevronRightIcon(): React.JSX.Element {
  return (
    <svg className="engine-card__chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 3.75L10.25 8 6 12.25" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function EditPencilIcon(): React.JSX.Element {
  return (
    <svg className="engine-card__edit-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.2 2.8a1.4 1.4 0 0 1 2 2L5.6 12.4l-2.8.8.8-2.8 7.6-7.6Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function RefreshGlyph({ spinning }: { spinning: boolean }): React.JSX.Element {
  return (
    <svg
      className={`engine-section-head__refresh-icon${spinning ? ' is-spinning' : ''}`}
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M13.2 8a5.2 5.2 0 1 1-1.4-3.55M13.5 2.8v2.6h-2.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export interface EngineCardDisplayContext {
  activeCardId: EngineCardId
  provider: TranslationProviderType
  baseUrl: string
  model: string
  hasKeyForDraft: boolean
  apiKeyDraft: string
  clearKeyRequested: boolean
  apiKeyPreview: string | null
  cliPreset: CliPreset
  cliCommand: string
  cliModel: string
  detectedClients: readonly DetectedLocalAiClient[]
  effectiveBalance: ProviderBalanceSnapshot | null
  savedSettings: TranslationSettings | null
  formatHostLabel(baseUrl: string): string
  formatCommandLeaf(command: string): string
}

interface CardDisplaySummary {
  pillLabel: string
  pillTone: 'ok' | 'draft' | 'muted' | 'warn'
  telemetryLabel: string
  telemetryValue: string
  meterPercent: number | null
  subline: string
  isNumericFigure?: boolean
}

function formatMoneyNumber(amount: number): string {
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
}

function buildCardSummary(card: EngineCardMeta, ctx: EngineCardDisplayContext): CardDisplaySummary {
  const isDraftSelected = ctx.activeCardId === card.id
  const savedCardId = ctx.savedSettings
    ? inferEngineCardId({
        provider: ctx.savedSettings.provider,
        baseUrl: ctx.savedSettings.openai.baseUrl,
        cliPreset: ctx.savedSettings.cli.preset
      })
    : null
  const savedApiCardId = ctx.savedSettings
    ? inferEngineCardId({
        provider: 'openai-compatible',
        baseUrl: ctx.savedSettings.openai.baseUrl,
        cliPreset: ctx.savedSettings.cli.preset
      })
    : null
  const isSavedActive = savedCardId === card.id
  const hasSavedApiProfile = Boolean(ctx.savedSettings && savedApiCardId === card.id && ctx.savedSettings.openai.hasApiKey)
  const hasSavedCliProfile = Boolean(
    ctx.savedSettings &&
      ctx.savedSettings.provider === 'cli' &&
      ctx.savedSettings.cli.preset === card.cliPreset &&
      ctx.savedSettings.cli.command
  )

  if (card.provider === 'openai-compatible') {
    const endpointBase = isDraftSelected
      ? ctx.baseUrl
      : savedApiCardId === card.id && ctx.savedSettings
        ? ctx.savedSettings.openai.baseUrl
        : card.defaultBaseUrl ?? ''
    const endpointModel = isDraftSelected
      ? ctx.model.trim() || card.defaultModel || '未填模型'
      : savedApiCardId === card.id && ctx.savedSettings
        ? ctx.savedSettings.openai.model
        : card.defaultModel || 'OpenAI 兼容模型'
    const hostLabel = endpointBase ? ctx.formatHostLabel(endpointBase) : '待填写 API 地址'
    const hasDraftKey = isDraftSelected
      ? !ctx.clearKeyRequested && (ctx.apiKeyDraft.trim().length > 0 || ctx.hasKeyForDraft)
      : hasSavedApiProfile

    if (card.id === 'api-deepseek') {
      const showLiveBalance =
        isDraftSelected &&
        ctx.effectiveBalance &&
        ctx.effectiveBalance.supported &&
        ctx.effectiveBalance.totalBalance !== null
      if (showLiveBalance && ctx.effectiveBalance && ctx.effectiveBalance.totalBalance !== null) {
        const total = ctx.effectiveBalance.totalBalance
        const sym = currencySymbol(ctx.effectiveBalance.currency)
        const meterPercent = total <= 0 ? 4 : Math.min(92, Math.max(18, Math.round(Math.log10(total + 1) * 42)))
        const topped = formatMoneyNumber(ctx.effectiveBalance.toppedUpBalance ?? 0)
        const granted = formatMoneyNumber(ctx.effectiveBalance.grantedBalance ?? 0)
        return {
          pillLabel: isSavedActive ? '生效中' : isDraftSelected ? '待保存' : '已配置',
          pillTone: isSavedActive ? 'ok' : 'draft',
          telemetryLabel: '剩余可用余额',
          telemetryValue: `${sym} ${formatMoneyNumber(total)}`,
          meterPercent,
          subline: `充值 ${sym}${topped} + 赠送 ${sym}${granted} · ${endpointModel}`,
          isNumericFigure: true
        }
      }
      if (isDraftSelected) {
        return {
          pillLabel: isSavedActive ? '生效中' : '待保存',
          pillTone: isSavedActive ? 'ok' : 'draft',
          telemetryLabel: '模型与端点',
          telemetryValue: endpointModel,
          meterPercent: hasDraftKey ? 68 : 22,
          subline: `${hostLabel} · ${hasDraftKey ? `已配置密钥 (${ctx.apiKeyPreview ?? '***'})` : '待填写 API Key'}`
        }
      }
      return {
        pillLabel: isSavedActive ? '生效中' : hasSavedApiProfile ? '已配置' : '未连接',
        pillTone: isSavedActive ? 'ok' : hasSavedApiProfile ? 'draft' : 'muted',
        telemetryLabel: hasSavedApiProfile ? '已保存端点' : card.categoryLabel,
        telemetryValue: endpointModel,
        meterPercent: null,
        subline: hasSavedApiProfile ? `${hostLabel} · 点击切换并查实时余额` : card.tagline
      }
    }

    if (card.id === 'api-ollama') {
      return {
        pillLabel: isSavedActive ? '生效中' : isDraftSelected ? '待保存' : '本机离线',
        pillTone: isSavedActive ? 'ok' : isDraftSelected ? 'draft' : 'muted',
        telemetryLabel: '本机推理模型',
        telemetryValue: endpointModel,
        meterPercent: isDraftSelected ? 100 : null,
        subline: `${hostLabel} · 无需密钥与外网费用`
      }
    }

    return {
      pillLabel: isSavedActive ? '生效中' : isDraftSelected ? '待保存' : hasSavedApiProfile ? '已配置' : '未连接',
      pillTone: isSavedActive ? 'ok' : isDraftSelected || hasSavedApiProfile ? 'draft' : 'muted',
      telemetryLabel: isDraftSelected ? '当前接口模型' : card.categoryLabel,
      telemetryValue: endpointModel,
      meterPercent: isDraftSelected ? (hasDraftKey ? 76 : 28) : null,
      subline:
        isDraftSelected || hasSavedApiProfile
          ? `${hostLabel} · ${hasDraftKey ? '已安全存储密钥' : '填写密钥后测试连接'}`
          : card.tagline
    }
  }

  const detected =
    card.cliPreset && card.cliPreset !== 'custom'
      ? ctx.detectedClients.find(item => item.preset === card.cliPreset) ?? null
      : null
  const activeCommand = isDraftSelected
    ? ctx.cliCommand.trim()
    : hasSavedCliProfile && ctx.savedSettings
      ? ctx.savedSettings.cli.command
      : detected?.command ?? ''
  const commandLeaf = activeCommand ? ctx.formatCommandLeaf(activeCommand) : card.cliPreset ?? 'custom'

  if (detected) {
    const badgeTone =
      isSavedActive
        ? 'ok'
        : isDraftSelected
          ? 'draft'
          : detected.status === 'ready'
            ? 'ok'
            : detected.status === 'gui-only'
              ? 'warn'
              : 'muted'
    const badgeLabel =
      isSavedActive
        ? '生效中'
        : isDraftSelected
          ? '待保存'
          : detected.status === 'ready'
            ? '已就绪'
            : detected.status === 'gui-only'
              ? '仅桌面端'
              : '未连接'
    const statusValue =
      isDraftSelected && ctx.cliModel.trim()
        ? `${commandLeaf} · ${ctx.cliModel.trim()}`
        : detected.status === 'ready'
          ? `${commandLeaf}${detected.version ? ` (${detected.version})` : ''}`
          : detected.status === 'gui-only'
            ? '仅桌面应用（无命令行）'
            : '未检测到命令'
    return {
      pillLabel: badgeLabel,
      pillTone: badgeTone,
      telemetryLabel: '本机 CLI 检测',
      telemetryValue: statusValue,
      meterPercent: isDraftSelected ? (detected.status === 'ready' ? 100 : 25) : null,
      subline: detected.command
        ? `${detected.source ? `${detected.source} · ` : ''}${detected.command}`
        : detected.hint
    }
  }

  return {
    pillLabel: isSavedActive ? '生效中' : isDraftSelected ? '待保存' : hasSavedCliProfile ? '已配置' : '未连接',
    pillTone: isSavedActive ? 'ok' : isDraftSelected || hasSavedCliProfile ? 'draft' : 'muted',
    telemetryLabel: '自定义可执行程序',
    telemetryValue: activeCommand ? commandLeaf : '等待指定路径',
    meterPercent: isDraftSelected ? (activeCommand ? 80 : 20) : null,
    subline: activeCommand || card.tagline
  }
}

export interface EngineStackedDeckProps extends EngineCardDisplayContext {
  pickerOpen: boolean
  loading: boolean
  refreshing: boolean
  onOpenPicker(): void
  onRefresh(): void
}

/** 渲染设置面板顶部的可折叠堆叠 AI 引擎卡片（主卡 + 底层 3 张渐隐退层卡）。 */
export function EngineStackedDeck({
  pickerOpen,
  loading,
  refreshing,
  onOpenPicker,
  onRefresh,
  ...ctx
}: EngineStackedDeckProps): React.JSX.Element {
  const activeMeta = getEngineCardMeta(ctx.activeCardId)
  const summary = buildCardSummary(activeMeta, ctx)

  return (
    <section className="engine-deck-section" aria-label="AI 引擎连接">
      <div className="engine-section-head">
        <span className="engine-section-head__title">AI 引擎连接</span>
        <button
          type="button"
          className="engine-section-head__refresh"
          data-testid="engine-deck-refresh-btn"
          aria-label="刷新引擎状态与余额"
          title="刷新服务商余额并重新扫描本机 CLI"
          disabled={loading || refreshing}
          onClick={onRefresh}
        >
          <RefreshGlyph spinning={refreshing} />
        </button>
      </div>

      <div className="engine-deck">
        <span className="engine-deck__layer engine-deck__layer--3" aria-hidden="true" />
        <span className="engine-deck__layer engine-deck__layer--2" aria-hidden="true" />
        <span className="engine-deck__layer engine-deck__layer--1" aria-hidden="true" />

        <button
          type="button"
          className="engine-deck__card"
          data-testid="engine-deck-trigger"
          data-engine-id={ctx.activeCardId}
          aria-haspopup="listbox"
          aria-expanded={pickerOpen}
          aria-label={`当前引擎 ${activeMeta.name}，点击展开全部引擎选择`}
          disabled={loading}
          onClick={onOpenPicker}
        >
          <div className="engine-deck__identity">
            <EngineBrandIcon cardId={ctx.activeCardId} />
            <div className="engine-deck__name-wrap">
              <strong className="engine-deck__name">{activeMeta.name}</strong>
              <span className={`engine-card__pill engine-card__pill--${summary.pillTone}`}>
                {summary.pillLabel}
              </span>
            </div>
          </div>

          <div className="engine-deck__telemetry">
            <div className="engine-deck__telemetry-top">
              <span className="engine-deck__telemetry-label">{summary.telemetryLabel}</span>
              <span
                className={`engine-deck__telemetry-value${summary.isNumericFigure ? ' is-figure' : ''}`}
              >
                {summary.telemetryValue}
              </span>
            </div>
            {summary.meterPercent !== null ? (
              <span className="engine-card__meter" aria-hidden="true">
                <span className="engine-card__meter-fill" style={{ width: `${summary.meterPercent}%` }} />
              </span>
            ) : null}
            <div className="engine-deck__telemetry-sub" title={summary.subline}>
              {summary.subline}
            </div>
          </div>

          <div className="engine-deck__trailing" aria-hidden="true">
            <ChevronRightIcon />
          </div>
        </button>
      </div>
    </section>
  )
}

export interface EngineCardPickerOverlayProps extends EngineCardDisplayContext {
  open: boolean
  onSelect(cardId: EngineCardId): void
  onClose(): void
}

/** 全覆盖磨砂背景下的可滚动 AI 引擎卡片选择器，中心卡片满尺寸高亮，上下方卡片平滑渐缩。 */
export function EngineCardPickerOverlay({
  open,
  onSelect,
  onClose,
  ...ctx
}: EngineCardPickerOverlayProps): React.JSX.Element | null {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const cardRefs = useRef<Partial<Record<EngineCardId, HTMLButtonElement | null>>>({})
  const rafRef = useRef<number | null>(null)
  const [visualsById, setVisualsById] = useState<Partial<Record<EngineCardId, PickerCardVisuals>>>({})

  const recomputeVisuals = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const vpRect = viewport.getBoundingClientRect()
    const vpHeight = vpRect.height || viewport.clientHeight || 380
    const vpCenterY = vpRect.top + vpHeight / 2
    const next: Partial<Record<EngineCardId, PickerCardVisuals>> = {}
    for (const card of ENGINE_CARDS) {
      const el = cardRefs.current[card.id]
      if (!el) continue
      const rect = el.getBoundingClientRect()
      next[card.id] = computePickerCardVisuals(rect.top + rect.height / 2, vpCenterY, vpHeight)
    }
    setVisualsById(next)
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    const viewport = viewportRef.current
    const activeEl = cardRefs.current[ctx.activeCardId]
    if (viewport && activeEl) {
      const targetScrollTop = activeEl.offsetTop + activeEl.offsetHeight / 2 - viewport.clientHeight / 2
      viewport.scrollTop = Math.max(0, targetScrollTop)
    }
    recomputeVisuals()
    const frameId = window.requestAnimationFrame(() => {
      recomputeVisuals()
      cardRefs.current[ctx.activeCardId]?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frameId)
  }, [open, ctx.activeCardId, recomputeVisuals])

  useEffect(() => {
    if (!open) return
    const viewport = viewportRef.current
    if (!viewport || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      recomputeVisuals()
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [open, recomputeVisuals])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
      }
    }
  }, [])

  if (!open) return null

  const handleScroll = (): void => {
    if (rafRef.current !== null) return
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null
      recomputeVisuals()
    })
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const activeElement = document.activeElement
    const currentIndex = ENGINE_CARDS.findIndex(card => cardRefs.current[card.id] === activeElement)
    const baseIndex =
      currentIndex >= 0 ? currentIndex : ENGINE_CARDS.findIndex(card => card.id === ctx.activeCardId)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const nextIndex = Math.max(0, Math.min(ENGINE_CARDS.length - 1, baseIndex + step))
    const nextCard = ENGINE_CARDS[nextIndex]
    const nextEl = cardRefs.current[nextCard.id]
    if (!nextEl) return
    nextEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
    nextEl.focus({ preventScroll: true })
  }

  return (
    <div
      className="engine-picker-overlay"
      data-testid="engine-picker-overlay"
      role="region"
      aria-label="选择 AI 引擎卡片列表"
      onMouseDown={event => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        className="engine-picker__header"
        onMouseDown={event => {
          if (event.target === event.currentTarget) {
            onClose()
          }
        }}
      >
        <div className="engine-picker__title-group">
          <h4>选择 AI 引擎</h4>
          <span>上下滚动浏览全部可用引擎，点击后返回配置细节</span>
        </div>
        <button
          type="button"
          className="engine-picker__close"
          data-testid="engine-picker-close-btn"
          onClick={onClose}
        >
          返回配置
        </button>
      </div>

      <div
        ref={viewportRef}
        className="engine-picker__viewport"
        data-testid="engine-picker-scroll"
        role="listbox"
        aria-label="选择 AI 引擎"
        tabIndex={0}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
      >
        <div
          className="engine-picker__list"
          onClick={event => {
            if (event.target === event.currentTarget) {
              onClose()
            }
          }}
        >
          {ENGINE_CARDS.map(card => {
            const isSelected = ctx.activeCardId === card.id
            const summary = buildCardSummary(card, ctx)
            const visual = visualsById[card.id] ?? {
              scale: isSelected ? 1 : 0.94,
              opacity: isSelected ? 1 : 0.72,
              isFocused: isSelected
            }
            return (
              <button
                key={card.id}
                ref={el => {
                  cardRefs.current[card.id] = el
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-testid={`engine-picker-card-${card.id}`}
                data-focused={visual.isFocused ? 'true' : 'false'}
                className={`engine-picker-card${isSelected ? ' is-selected' : ''}`}
                style={{
                  transform: `scale(${visual.scale})`,
                  opacity: visual.opacity
                }}
                onClick={() => onSelect(card.id)}
              >
                <div className="engine-picker-card__identity">
                  <EngineBrandIcon cardId={card.id} />
                  <div className="engine-picker-card__title-wrap">
                    <div className="engine-picker-card__name-row">
                      <strong>{card.name}</strong>
                      <span className={`engine-card__pill engine-card__pill--${summary.pillTone}`}>
                        {summary.pillLabel}
                      </span>
                    </div>
                    <span className="engine-picker-card__sub" title={summary.subline}>
                      {summary.subline}
                    </span>
                  </div>
                </div>

                <div className="engine-picker-card__center">
                  <span className="engine-picker-card__meta-label">{summary.telemetryLabel}</span>
                  <span
                    className={`engine-picker-card__meta-value${summary.isNumericFigure ? ' is-figure' : ''}`}
                  >
                    {summary.telemetryValue}
                  </span>
                  {summary.meterPercent !== null ? (
                    <span className="engine-card__meter" aria-hidden="true">
                      <span className="engine-card__meter-fill" style={{ width: `${summary.meterPercent}%` }} />
                    </span>
                  ) : null}
                </div>

                <div className="engine-picker-card__trailing" aria-hidden="true">
                  <EditPencilIcon />
                  <ChevronRightIcon />
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
