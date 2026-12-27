import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { DetectedLocalAiClient, DocumentRecord, TranslatedBlockRecord, TranslatePageResult, TranslationSettings } from '../../../../shared/contracts'
import type { PageLayoutResult } from '../reader/layout-analysis'
import type { ReaderMirrorState } from '../reader/PdfViewer'
import type { ReaderViewMode } from '../workspace/WorkspaceTabsBar'
import { previewDestination, previewPages, classifyPdfLanguageFromText, isTranslationEngineConfigured, type UnconfiguredEnginePromptState } from './auto-translate'
import type { FailedPages } from './batch-translation'
import { buildPageTranslationInputs, isUsableTranslation, mergePageTranslationRecords } from './pane-translation-helpers'
import { buildPageTranslationContext } from './translation-context'
import { formatTranslationErrorMessage } from './translation-error'
import { countTranslatedBlocks } from './TranslationPanel'
import type { useBatchTranslation } from './useBatchTranslation'
import type { useTranslationJobs } from './useTranslationJobs'

const PREFETCH_NEXT_PAGE_STORAGE_KEY = 'paperflow:prefetch-next-page'

type PreviewContext = Pick<Parameters<typeof useBatchTranslation>[0],
  'selectedDocumentId' | 'selectedDocumentIdRef' | 'layoutsRef' | 'translationsByPageRef' |
  'analyzePageRef' | 'handlePageLayout' | 'setTranslationsByPage' | 'setTranslationError' | 'handleTranslationErrorToast'>
type JobState = Pick<ReturnType<typeof useTranslationJobs>, 'jobs' | 'translatingPagesByDocId' | 'batchQueuesByDocId'>

interface Options extends PreviewContext, JobState {
  taskOwnsSelection: boolean
  docByIdRef: RefObject<ReadonlyMap<string, DocumentRecord>>
  mirrorState: Pick<ReaderMirrorState, 'currentPage' | 'pageCount' | 'toolbarDisabled'>
  viewMode: ReaderViewMode
  viewModeRef: RefObject<ReaderViewMode>
  isCompareMode: boolean
  isCompareModeRef: RefObject<boolean>
  layouts: ReadonlyMap<number, PageLayoutResult>
  translationsByPage: ReadonlyMap<number, Map<string, TranslatedBlockRecord>>
  translationSettings: TranslationSettings | null
  failedPages: FailedPages | undefined
  prefetchedPagesRef: RefObject<Set<string>>
  autoTranslateRequestedDocumentRef: RefObject<string | null>
  autoTranslateEvaluatedRef: RefObject<Set<string>>
  autoTranslateInFlightRef: RefObject<Set<string>>
  autoTranslateRetryTick: number
  setUnconfiguredPrompt: Dispatch<SetStateAction<UnconfiguredEnginePromptState | null>>
  handleTranslateBatch: ReturnType<typeof useBatchTranslation>
  handleTranslationCompleted(id: string, result: TranslatePageResult, options: { suppressToast: boolean }): void
}

// 预取受用户设置控制，双栏预译另需显式打开请求。两者共享当前文献的任务和缓存。
export function useTranslationPreview({
  taskOwnsSelection,
  selectedDocumentId, selectedDocumentIdRef, docByIdRef, mirrorState, viewMode, viewModeRef,
  isCompareMode, isCompareModeRef, layouts, layoutsRef, analyzePageRef, translationsByPage,
  translationsByPageRef, translationSettings, translatingPagesByDocId, batchQueuesByDocId, failedPages,
  prefetchedPagesRef, autoTranslateRequestedDocumentRef, autoTranslateEvaluatedRef, autoTranslateInFlightRef,
  autoTranslateRetryTick, setUnconfiguredPrompt, jobs, handlePageLayout, handleTranslateBatch,
  setTranslationsByPage, setTranslationError, handleTranslationCompleted, handleTranslationErrorToast
}: Options) {
  const [prefetchNextPage, setPrefetchNextPage] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PREFETCH_NEXT_PAGE_STORAGE_KEY) === 'true'
    } catch {
      return false
    }
  })

  const handlePrefetchNextPageChange = useCallback((enabled: boolean): void => {
    setPrefetchNextPage(enabled)
    try {
      localStorage.setItem(PREFETCH_NEXT_PAGE_STORAGE_KEY, enabled ? 'true' : 'false')
    } catch {
      // 忽略存储配额限制
    }
  }, [])

  const translatingPagesByDocIdRef = useRef(translatingPagesByDocId)
  translatingPagesByDocIdRef.current = translatingPagesByDocId
  const batchQueuesByDocIdRef = useRef(batchQueuesByDocId)
  const managed = useRef(taskOwnsSelection)
  managed.current = taskOwnsSelection
  batchQueuesByDocIdRef.current = batchQueuesByDocId
  const translatingPage = selectedDocumentId ? (translatingPagesByDocId[selectedDocumentId] ?? null) : null
  const batchQueue = selectedDocumentId ? (batchQueuesByDocId[selectedDocumentId] ?? null) : null

  useEffect(() => {
    if (
      taskOwnsSelection || !prefetchNextPage ||
      viewMode === 'source' ||
      !selectedDocumentId ||
      mirrorState.pageCount <= 1 ||
      translatingPage !== null ||
      batchQueue !== null
    ) {
      return
    }
    const nextPage = mirrorState.currentPage + 1
    if (nextPage > mirrorState.pageCount || failedPages) return
    const currentLayout = layouts.get(mirrorState.currentPage)
    const currentProgress = countTranslatedBlocks(currentLayout, translationsByPage.get(mirrorState.currentPage))
    if (currentProgress.total === 0 || currentProgress.translated < currentProgress.total) {
      return
    }
    const prefetchKey = `${selectedDocumentId}:${nextPage}`
    if (prefetchedPagesRef.current.has(prefetchKey)) {
      return
    }

    const settingsSignal = jobs.settingsSignal
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (settingsSignal.aborted || cancelled || selectedDocumentIdRef.current !== selectedDocumentId) return
      const key = 'prefetch:' + nextPage
      const signal = jobs.begin(selectedDocumentId, key)
      if (!signal) return
      prefetchedPagesRef.current.add(prefetchKey)
      void (async () => {
        let nextLayout = layoutsRef.current.get(nextPage)
        if (!nextLayout && analyzePageRef.current) {
          const analyzed = await analyzePageRef.current(nextPage).catch(() => null)
          if (analyzed && !cancelled && selectedDocumentIdRef.current === selectedDocumentId) {
            handlePageLayout(nextPage, analyzed)
            nextLayout = analyzed
          }
        }
        if (signal.aborted || cancelled || selectedDocumentIdRef.current !== selectedDocumentId || !nextLayout) return
        const blocks = buildPageTranslationInputs(nextLayout)
        if (blocks.length === 0) return

        const cachedRows = await window.paperflow
          .getPageTranslations(selectedDocumentId, nextPage)
          .catch(() => [] as TranslatedBlockRecord[])
        const cachedById = new Map(cachedRows.map(r => [r.blockId, r]))
        const allCached = blocks.every(block =>
          isUsableTranslation(cachedById.get(block.blockId), block.sourceHash, block.sourceText)
        )
        if (signal.aborted || allCached || cancelled || selectedDocumentIdRef.current !== selectedDocumentId) return

        const context = buildPageTranslationContext(
          layoutsRef.current,
          nextPage,
          translationsByPageRef.current
        )
        const result = await window.paperflow
          .translatePage({
            clientRevision: jobs.revision,
            documentId: selectedDocumentId,
            pageNumber: nextPage,
            blocks,
            force: false,
            ...(context ? { context } : {})
          })
          .catch(() => null)
        if (signal.aborted || !result || cancelled || selectedDocumentIdRef.current !== selectedDocumentId) return
        setTranslationsByPage(prev => mergePageTranslationRecords(prev, nextPage, result.items))
        void handleTranslationCompleted(selectedDocumentId, result, { suppressToast: true })
      })().finally(() => jobs.finish(selectedDocumentId, signal, key))
    }, 900)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [
    taskOwnsSelection,
    prefetchNextPage,
    viewMode,
    selectedDocumentId,
    mirrorState.currentPage,
    mirrorState.pageCount,
    translatingPage,
    batchQueue,
    failedPages,
    layouts,
    translationsByPage,
    handlePageLayout,
    handleTranslationCompleted,
    prefetchedPagesRef, selectedDocumentIdRef, layoutsRef, analyzePageRef, translationsByPageRef, setTranslationsByPage,
    jobs
  ])

  const [offer, setOffer] = useState<{
    id: string; title: string; pages: number[]; destination: string; settings: TranslationSettings
    start(): void
  } | null>(null)
  const currentPageRef = useRef(mirrorState.currentPage)
  currentPageRef.current = mirrorState.currentPage

  // 只在主动切换双栏时本地判断语言。发给引擎前须明确同意这一次的页码与目标。
  useEffect(() => {
    if (offer && (offer.id !== selectedDocumentId || viewMode !== 'dual' || isCompareMode ||
      offer.settings !== translationSettings || taskOwnsSelection || offer.pages[0] !== mirrorState.currentPage)) {
      setOffer(null)
      autoTranslateEvaluatedRef.current.delete(offer.id)
    }
  }, [offer, selectedDocumentId, viewMode, isCompareMode, translationSettings, taskOwnsSelection,
    mirrorState.currentPage, autoTranslateEvaluatedRef])
  useEffect(() => {
    if (
      taskOwnsSelection || !selectedDocumentId ||
      autoTranslateRequestedDocumentRef.current !== selectedDocumentId ||
      failedPages ||
      viewMode !== 'dual' ||
      isCompareMode ||
      mirrorState.pageCount <= 0 ||
      mirrorState.toolbarDisabled ||
      !translationSettings
    ) {
      return
    }
    if (
      autoTranslateEvaluatedRef.current.has(selectedDocumentId) ||
      autoTranslateInFlightRef.current.has(selectedDocumentId)
    ) {
      return
    }
    if (
      translatingPagesByDocIdRef.current[selectedDocumentId] !== undefined ||
      batchQueuesByDocIdRef.current[selectedDocumentId] !== undefined
    ) {
      return
    }

    const targetDocId = selectedDocumentId
    const totalPageCount = mirrorState.pageCount
    const currentSettings = translationSettings
    const doc = docByIdRef.current.get(targetDocId)
    const docTitle = doc?.displayTitle || doc?.originalFilename || ''
    const settingsSignal = jobs.settingsSignal
    const stillRequested = (): boolean => !managed.current && !settingsSignal.aborted && selectedDocumentIdRef.current === targetDocId &&
      autoTranslateRequestedDocumentRef.current === targetDocId && viewModeRef.current === 'dual' && !isCompareModeRef.current

    autoTranslateEvaluatedRef.current.add(targetDocId)
    autoTranslateInFlightRef.current.add(targetDocId)

    void (async () => {
      try {
        const existingPages = await window.paperflow.listDocumentTranslations(targetDocId)
        if (settingsSignal.aborted) return
        const hasAnyTranslated = existingPages.some(page =>
          page.items.some(item => item.translatedText.trim().length > 0)
        )
        if (hasAnyTranslated) {
          return
        }
        if (!stillRequested()) {
          autoTranslateEvaluatedRef.current.delete(targetDocId)
          return
        }

        const page1Layout =
          layoutsRef.current.get(1) ?? (await analyzePageRef.current?.(1).catch(() => null)) ?? null
        if (settingsSignal.aborted) return
        if (!page1Layout || !stillRequested()) {
          autoTranslateEvaluatedRef.current.delete(targetDocId)
          return
        }
        handlePageLayout(1, page1Layout)

        const page1Blocks = buildPageTranslationInputs(page1Layout)
        let sampleText = page1Blocks.map(block => block.sourceText).join('\n')
        let lang = classifyPdfLanguageFromText(sampleText)
        let page2Layout: PageLayoutResult | null = null

        if (lang === 'insufficient' && totalPageCount >= 2) {
          page2Layout =
            layoutsRef.current.get(2) ?? (await analyzePageRef.current?.(2).catch(() => null)) ?? null
          if (!stillRequested()) {
            autoTranslateEvaluatedRef.current.delete(targetDocId)
            return
          }
          if (page2Layout) {
            handlePageLayout(2, page2Layout)
            const page2Blocks = buildPageTranslationInputs(page2Layout)
            sampleText = `${sampleText}\n${page2Blocks.map(block => block.sourceText).join('\n')}`
            lang = classifyPdfLanguageFromText(sampleText)
          }
        }

        if (lang !== 'non-chinese') {
          return
        }

        let detectedClients: DetectedLocalAiClient[] | null = null
        if (
          currentSettings.provider === 'cli' &&
          (currentSettings.cli.preset === 'codex' || currentSettings.cli.preset === 'gemini') &&
          currentSettings.cli.command.trim().toLowerCase() === currentSettings.cli.preset
        ) {
          detectedClients = await window.paperflow.detectLocalAiClients().catch(() => null)
          if (!stillRequested()) {
            autoTranslateEvaluatedRef.current.delete(targetDocId)
            return
          }
        }

        if (!isTranslationEngineConfigured(currentSettings, detectedClients)) {
          if (stillRequested()) {
            setUnconfiguredPrompt({ documentId: targetDocId, documentTitle: docTitle })
          }
          return
        }

        if (
          !stillRequested() ||
          translatingPagesByDocIdRef.current[targetDocId] !== undefined ||
          batchQueuesByDocIdRef.current[targetDocId] !== undefined
        ) {
          return
        }

        setUnconfiguredPrompt(curr => (curr?.documentId === targetDocId ? null : curr))
        const start = currentPageRef.current
        const pages = previewPages(start, totalPageCount)
        if (pages.length === 0) return
        const previewLayouts = new Map([[1, page1Layout]])
        if (page2Layout) previewLayouts.set(2, page2Layout)
        setOffer({
          id: targetDocId, title: docTitle, pages, settings: currentSettings, destination: previewDestination(currentSettings),
          start() {
            const valid = () => stillRequested() && pages.includes(currentPageRef.current)
            if (valid() && currentPageRef.current === start) {
              void handleTranslateBatch(start, { preview: { layouts: previewLayouts, stillRequested: valid } })
            }
          }
        })
      } catch (err: unknown) {
        if (!stillRequested()) return
        const message = formatTranslationErrorMessage(err)
        if (!/已取消/.test(message)) {
          handleTranslationErrorToast(message)
          if (selectedDocumentIdRef.current === targetDocId) {
            setTranslationError(message)
          }
        }
      } finally {
        if (!settingsSignal.aborted) autoTranslateInFlightRef.current.delete(targetDocId)
      }
    })()
  }, [
    taskOwnsSelection,
    selectedDocumentId,
    isCompareMode,
    viewMode,
    mirrorState.pageCount,
    mirrorState.toolbarDisabled,
    translationSettings,
    autoTranslateRetryTick,
    jobs,
    failedPages,
    handlePageLayout,
    handleTranslateBatch,
    handleTranslationErrorToast,
    selectedDocumentIdRef, docByIdRef, viewModeRef, layoutsRef, analyzePageRef,
    autoTranslateRequestedDocumentRef, autoTranslateEvaluatedRef, autoTranslateInFlightRef,
    setUnconfiguredPrompt, setTranslationError, isCompareModeRef
  ])

  const previewOffer = offer && offer.id === selectedDocumentId && offer.settings === translationSettings &&
    viewMode === 'dual' && !isCompareMode && !taskOwnsSelection && offer.pages[0] === mirrorState.currentPage ? offer : null
  function answerPreview(allow: boolean) {
    setOffer(null)
    if (!previewOffer) return
    if (allow) previewOffer.start()
    else {
      autoTranslateRequestedDocumentRef.current = null
      autoTranslateEvaluatedRef.current.delete(previewOffer.id)
    }
  }

  return { prefetchNextPage, handlePrefetchNextPageChange, previewOffer, answerPreview }
}
