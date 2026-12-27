import { useCallback, useEffect, useRef, useState } from 'react'
import type { QuickTranslateResult, QuickTranslateSettings } from '../../../../shared/contracts'
import type { PaneSelectionSnapshot, PaneStudyHandle } from '../reader/SplitPdfPane'
import type { QuickTranslateAnchorRect } from './QuickTranslatePopover'
import { classifyQuickTranslateSelection, resolveAlignedPageTranslation } from './quick-translate-rules'

const DEFAULT_QUICK_TRANSLATE_SETTINGS: QuickTranslateSettings = {
  enabled: true,
  onlineEnabled: false,
  preferredSource: 'auto'
}

const SELECTION_DEBOUNCE_MS = 140
const POST_CENTERING_REANCHOR_MS = 420

export interface QuickTranslateUiState {
  selectionKey: string
  stage: 'trigger' | 'card'
  mode: 'word' | 'sentence'
  queryText: string
  documentId: string
  translatedSentence?: string
  reusablePageTranslation?: string
  anchor: QuickTranslateAnchorRect
  loading: boolean
  result: QuickTranslateResult | null
  error: string | null
}

function measureSelectionAnchorRect(
  selection: PaneSelectionSnapshot,
  paneHandle: PaneStudyHandle | null
): QuickTranslateAnchorRect | null {
  const domSelection = window.getSelection()
  if (domSelection && !domSelection.isCollapsed && domSelection.rangeCount > 0) {
    try {
      const range = domSelection.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      if (rect.width > 0.5 && rect.height > 0.5) {
        return {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height
        }
      }
      const rects = Array.from(range.getClientRects()).filter(r => r.width > 0.5 && r.height > 0.5)
      if (rects.length > 0) {
        const left = Math.min(...rects.map(r => r.left))
        const top = Math.min(...rects.map(r => r.top))
        const right = Math.max(...rects.map(r => r.right))
        const bottom = Math.max(...rects.map(r => r.bottom))
        return { left, top, right, bottom, width: right - left, height: bottom - top }
      }
    } catch {
      // 回退到 PDF 页框几何推算
    }
  }

  // 回退：使用选区首个 PDF 矩形和页面布局推算视口坐标
  const firstRect = selection.sourceRects[0]
  const pdfScrollEl = paneHandle?.getScrollElements().pdf
  const layout = paneHandle?.getLayouts().get(selection.pageNumber)
  if (!firstRect || !pdfScrollEl || !layout || layout.naturalWidth <= 0 || layout.naturalHeight <= 0) {
    return null
  }
  const surface = pdfScrollEl.querySelector<HTMLElement>(
    `.pdf-page[data-page-number="${selection.pageNumber}"] .pdf-page-surface`
  )
  if (!surface) return null
  const box = surface.getBoundingClientRect()
  if (box.width <= 0 || box.height <= 0) return null
  const scaleX = box.width / layout.naturalWidth
  const scaleY = box.height / layout.naturalHeight
  const left = box.left + firstRect.x * scaleX
  const width = Math.max(12, firstRect.width * scaleX)
  const height = Math.max(12, firstRect.height * scaleY)
  const top = box.bottom - (firstRect.y + firstRect.height) * scaleY
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height
  }
}

export interface UseQuickTranslateParams {
  effectiveSelection: PaneSelectionSnapshot | null
  targetLanguage?: string
  suppressed: boolean
  resolvePaneHandle(paneId: string): PaneStudyHandle | null
}

export function useQuickTranslate({
  effectiveSelection,
  targetLanguage,
  suppressed,
  resolvePaneHandle
}: UseQuickTranslateParams): {
  settings: QuickTranslateSettings
  setSettings: (next: QuickTranslateSettings) => void
  state: QuickTranslateUiState | null
  dismiss: () => void
  expandTrigger: () => void
  retry: () => void
} {
  const [settings, setSettings] = useState<QuickTranslateSettings>(DEFAULT_QUICK_TRANSLATE_SETTINGS)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [state, setState] = useState<QuickTranslateUiState | null>(null)
  const stateRef = useRef<QuickTranslateUiState | null>(null)
  stateRef.current = state

  const seqRef = useRef(0)
  const activeReqIdRef = useRef<string | null>(null)
  const debounceTimerRef = useRef<number | null>(null)
  const reanchorTimerRef = useRef<number | null>(null)
  const lastSelectionKeyRef = useRef<string | null>(null)

  const resolvePaneHandleRef = useRef(resolvePaneHandle)
  resolvePaneHandleRef.current = resolvePaneHandle
  const effectiveSelectionRef = useRef(effectiveSelection)
  effectiveSelectionRef.current = effectiveSelection

  useEffect(() => {
    let active = true
    void window.paperflow
      .getQuickTranslateSettings()
      .then(loaded => {
        if (!active) return
        setSettings(loaded)
        setSettingsLoaded(true)
      })
      .catch(() => {
        if (active) setSettingsLoaded(true)
      })
    return () => {
      active = false
    }
  }, [])

  const clearTimers = useCallback((): void => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (reanchorTimerRef.current !== null) {
      window.clearTimeout(reanchorTimerRef.current)
      reanchorTimerRef.current = null
    }
  }, [])

  const cancelInFlight = useCallback((): void => {
    const reqId = activeReqIdRef.current
    activeReqIdRef.current = null
    if (reqId) {
      void window.paperflow.cancelQuickTranslate(reqId).catch(() => {})
    }
  }, [])

  const dismiss = useCallback((): void => {
    clearTimers()
    cancelInFlight()
    seqRef.current += 1
    setState(null)
  }, [clearTimers, cancelInFlight])

  const runLookup = useCallback(
    (params: {
      selectionKey: string
      mode: 'word' | 'sentence'
      queryText: string
      documentId: string
      translatedSentence?: string
      reusablePageTranslation?: string
      anchor: QuickTranslateAnchorRect
    }): void => {
      cancelInFlight()
      const mySeq = ++seqRef.current

      // 整句且本页已译覆盖 ≥ 70%：零 IPC、零外网直接复用本页高质量译文
      if (params.reusablePageTranslation) {
        setState({
          selectionKey: params.selectionKey,
          stage: 'card',
          mode: params.mode,
          queryText: params.queryText,
          documentId: params.documentId,
          translatedSentence: params.translatedSentence,
          reusablePageTranslation: params.reusablePageTranslation,
          anchor: params.anchor,
          loading: false,
          result: {
            source: 'page-cache',
            query: params.queryText,
            translatedText: params.reusablePageTranslation
          },
          error: null
        })
        return
      }

      const requestId = `qt-${mySeq}-${Date.now()}`
      activeReqIdRef.current = requestId

      setState({
        selectionKey: params.selectionKey,
        stage: 'card',
        mode: params.mode,
        queryText: params.queryText,
        documentId: params.documentId,
        translatedSentence: params.translatedSentence,
        anchor: params.anchor,
        loading: true,
        result: null,
        error: null
      })

      void window.paperflow
        .quickTranslate({
          requestId,
          text: params.queryText,
          mode: params.mode,
          ...(targetLanguage ? { targetLanguage } : {}),
          documentId: params.documentId,
          ...(params.translatedSentence ? { translatedSentence: params.translatedSentence } : {})
        })
        .then(result => {
          if (seqRef.current !== mySeq) return
          if (activeReqIdRef.current === requestId) activeReqIdRef.current = null
          setState(prev =>
            prev && prev.selectionKey === params.selectionKey
              ? { ...prev, loading: false, result, error: null }
              : prev
          )
        })
        .catch((err: unknown) => {
          if (seqRef.current !== mySeq) return
          if (activeReqIdRef.current === requestId) activeReqIdRef.current = null
          const rawMessage = err instanceof Error ? err.message : '即时翻译失败，请稍后重试。'
          const message = rawMessage.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
          if (/已取消/.test(message)) return
          setState(prev =>
            prev && prev.selectionKey === params.selectionKey
              ? { ...prev, loading: false, result: null, error: message }
              : prev
          )
        })
    },
    [cancelInFlight, targetLanguage]
  )

  useEffect(() => {
    if (!settingsLoaded || !settings.enabled || suppressed || !effectiveSelection) {
      // 关闭设置面板时不应把启用联网前的旧选区重新发送。
      if (!effectiveSelection || effectiveSelection.committed === false) lastSelectionKeyRef.current = null
      dismiss()
      return
    }

    // 严格区分：仅真实文本拖拽/双击选区且已释放（committed !== false）才触发，单击整句居中不触发
    if (effectiveSelection.interaction !== 'selection' || effectiveSelection.committed === false) {
      lastSelectionKeyRef.current = null
      dismiss()
      return
    }

    const classification = classifyQuickTranslateSelection(effectiveSelection.quoteText, {
      targetLanguage,
      isFormulaBlockOnly: effectiveSelection.isFormulaBlockOnly
    })
    if (classification.kind === 'ignore') {
      lastSelectionKeyRef.current = null
      dismiss()
      return
    }

    const first = effectiveSelection.sourceRects[0]
    const selectionKey = JSON.stringify([
      effectiveSelection.paneId, effectiveSelection.documentId, effectiveSelection.pageNumber,
      effectiveSelection.origin, first?.x, first?.y, targetLanguage, classification.kind, classification.text
    ])
    if (lastSelectionKeyRef.current === selectionKey) {
      return
    }
    lastSelectionKeyRef.current = selectionKey

    dismiss()

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null
      const latestSelection = effectiveSelectionRef.current
      if (!latestSelection) return
      const paneHandle = resolvePaneHandleRef.current(latestSelection.paneId)
      const anchor = measureSelectionAnchorRect(latestSelection, paneHandle)
      if (!anchor) {
        lastSelectionKeyRef.current = null
        return
      }

      const layout = paneHandle?.getLayouts().get(latestSelection.pageNumber)
      const pageTranslations = paneHandle?.getTranslationsByPage().get(latestSelection.pageNumber)
      const aligned = resolveAlignedPageTranslation({
        selectedText: classification.text,
        sentenceIds: latestSelection.sentenceIds,
        blockKeys: latestSelection.blockKeys,
        layout,
        pageTranslations,
        mode: classification.kind
      })

      const scheduleReanchor = (): void => {
        reanchorTimerRef.current = window.setTimeout(() => {
          reanchorTimerRef.current = null
          const curSel = effectiveSelectionRef.current
          if (!curSel) return
          const curHandle = resolvePaneHandleRef.current(curSel.paneId)
          const freshAnchor = measureSelectionAnchorRect(curSel, curHandle)
          if (!freshAnchor) return
          setState(prev =>
            prev && prev.selectionKey === selectionKey ? { ...prev, anchor: freshAnchor } : prev
          )
        }, POST_CENTERING_REANCHOR_MS)
      }

      if (classification.kind === 'long-selection') {
        setState({
          selectionKey,
          stage: 'trigger',
          mode: 'sentence',
          queryText: classification.text,
          documentId: latestSelection.documentId,
          translatedSentence: aligned.alignedTranslatedSentence,
          reusablePageTranslation: aligned.reusablePageTranslation,
          anchor,
          loading: false,
          result: null,
          error: null
        })
        scheduleReanchor()
        return
      }

      runLookup({
        selectionKey,
        mode: classification.kind === 'word' ? 'word' : 'sentence',
        queryText: classification.text,
        documentId: latestSelection.documentId,
        translatedSentence: aligned.alignedTranslatedSentence,
        reusablePageTranslation: aligned.reusablePageTranslation,
        anchor
      })
      scheduleReanchor()
    }, SELECTION_DEBOUNCE_MS)

    // 邻页布局更新会重建同一选区对象。仅在选区变化、主动关闭或卸载时取消计时。
  }, [
    settingsLoaded,
    settings.enabled,
    suppressed,
    effectiveSelection,
    targetLanguage,
    dismiss,
    runLookup
  ])

  // 用户手动滚轮滚动正文时自动收起浮窗（保留卡片内部滚动，不被程序化居中动画误关）
  useEffect(() => {
    if (!state) return
    const handleWheel = (event: WheelEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-quick-translate-ui="true"]')) {
        return
      }
      dismiss()
    }
    window.addEventListener('wheel', handleWheel, { passive: true, capture: true })
    return () => {
      window.removeEventListener('wheel', handleWheel, true)
    }
  }, [state, dismiss])

  useEffect(() => {
    return () => {
      lastSelectionKeyRef.current = null
      clearTimers()
      cancelInFlight()
    }
  }, [clearTimers, cancelInFlight])

  const expandTrigger = useCallback((): void => {
    const current = stateRef.current
    if (!current || current.stage !== 'trigger') return
    runLookup({
      selectionKey: current.selectionKey,
      mode: current.mode,
      queryText: current.queryText,
      documentId: current.documentId,
      translatedSentence: current.translatedSentence,
      reusablePageTranslation: current.reusablePageTranslation,
      anchor: current.anchor
    })
  }, [runLookup])

  const retry = useCallback((): void => {
    const current = stateRef.current
    if (!current) return
    runLookup({
      selectionKey: current.selectionKey,
      mode: current.mode,
      queryText: current.queryText,
      documentId: current.documentId,
      translatedSentence: current.translatedSentence,
      reusablePageTranslation: current.reusablePageTranslation,
      anchor: current.anchor
    })
  }, [runLookup])

  return {
    settings,
    setSettings,
    state,
    dismiss,
    expandTrigger,
    retry
  }
}
