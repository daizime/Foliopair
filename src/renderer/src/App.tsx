import { useStudyContexts } from './features/study/useStudyContexts'
import { annotationsByPage } from '../../shared/annotation-pages'
import { useShortcuts } from './features/study/useShortcuts'
import { selectContextPanes } from './features/study/context-panes'
import { useWorkspacePanes, PRIMARY_PANE_ID, hasDraggedFiles } from './features/workspace/useWorkspacePanes'
import { useLibraryWidth, MIN_LIBRARY_WIDTH_PX, MAX_LIBRARY_WIDTH_PX, DEFAULT_LIBRARY_WIDTH_PX } from './features/workspace/useLibraryWidth'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MutableRefObject
} from 'react'
import { isLikelyMessyAcademicFilename, type FirstPageCitationSource } from '../../shared/citation'
import type {
  AiChatScope,
  AiMessageCitation,
  AnnotationColor,
  AnnotationRecord,
  DocumentRecord,
  DocumentTranslationScope,
  ExplainMode,
  ExportFolderPdfsInput,
  ExportTranslationPage,
  ExportTranslationPageBlock,
  LibrarySearchHit,
  ProviderBalanceSnapshot,
  ResearchProfile,
  TranslatePageResult,
  TranslatedBlockRecord,
  TranslationExportFormat,
  TranslationSettings,
  UsageStatsSummary
} from '../../shared/contracts'
import { formatResearchProfileBadge } from '../../shared/research-onboarding'
import { FolderSettingsModal } from './features/library/FolderSettingsModal'
import { extractTitleFromPdfBytes } from './features/reader/pdf-title-extract'
import { ResearchOnboardingModal } from './features/onboarding/ResearchOnboardingModal'
import { AiChatWidget, type AiChatDockMetrics, type AiChatDockMode } from './features/study/AiChatWidget'
import { executeCitationFocus } from './features/study/citation-focus'
import { createDocumentRagIndexer } from './features/study/rag-indexer'
import {
  PaneExpandIcon,
  PaneOutlineIcon,
  PaneSearchIcon,
  SplitPdfPane,
  type PaneSelectionSnapshot,
  type PaneStudyHandle
} from './features/reader/SplitPdfPane'
import { closeSplitPane, describeDropAction, DOC_DRAG_MIME, formatPaneBadgeShort, formatPaneSlotLabel, getPaneViewMode, PANE_DRAG_MIME, setActiveWorkspaceDrag, type SplitPaneViewMode } from './features/reader/split-panes'
import {
  countTranslatedBlocks,
  LockIcon,
  TranslationPanel,
  type TargetSentenceHover,
  type TargetSentenceSelection
} from './features/translation/TranslationPanel'
import { TranslationSettingsModal } from './features/translation/TranslationSettingsModal'
import {
  buildLowBalanceErrorToast,
  buildTranslationCompletionToast,
  formatHeaderEnginePill,
  type UsageToastState
} from './features/translation/usage-format'
import { useReadingHistory } from './features/reader/useReadingHistory'
import { restoreTranslatedScroll } from './features/reader/reading-history'
import { SmartCollections } from './features/library/SmartCollections'
import { FocusDialog } from './features/translation/FocusDialog'
import { CommandPalette, type Command } from './features/workspace/CommandPalette'
import { OfflineExample } from './features/workspace/OfflineExample'
import { ToolDialog } from './components/ToolDialog'
import { ResearchDesk, type ResearchSeed } from './features/study/ResearchDesk'
import { useTranslationPreview } from './features/translation/useTranslationPreview'
import { useBatchTranslation } from './features/translation/useBatchTranslation'
import { useTranslationTasks } from './features/translation/useTranslationTasks'
import { TranslationTaskCenter } from './features/translation/TranslationTaskCenter'
import {
  SelectionCompanionBar,
  type ExplainCardState,
  type SelectionCompanionState
} from './features/study/SelectionCompanionBar'
import { QuickTranslatePopover, type QuickTranslateContainerBounds } from './features/study/QuickTranslatePopover'
import { useQuickTranslate } from './features/study/useQuickTranslate'
import { AnnotationsDrawer } from './features/study/AnnotationsDrawer'
import { CitationModal } from './features/study/CitationModal'
import { ShortcutSettings } from './features/study/ShortcutSettings'
import {
  matchesShortcutEvent
} from './features/study/shortcuts'
import { getBlockPlainText, useReferencePeek, useReferencePeekState } from './features/study/useReferencePeek'
import './assets/themes.css'
import {
  hitTestPageSentence,
  matchSelectionRegionsToSentences
} from './features/translation/sentence-alignment'
import { formatTranslationErrorMessage } from './features/translation/translation-error'
import { buildExplanationNote, captureExplanation } from './features/study/explanation-note'
import {
  buildPageTranslationInputs,
  buildSingleBlockTranslationInput,
  computeVisibleHoveredSourceSentence,
  isSamePageLayout,
  isUsableTranslation,
  mergePageTranslationRecords,
  reduceLeftSourceInteract,
  reduceRightSentenceSelect,
  resolveLeftSourceHover,
  resolveRightSentenceHover,
  sameHoveredSentenceLink,
  type ActiveSentenceLink,
  type HoveredSentenceLink
} from './features/translation/pane-translation-helpers'
import {
  cancelActiveContainerAnimations,
  scheduleFocusAndCenterActiveSentence
} from './features/translation/sentence-centering'
import { WorkspaceHeader, type ReadingTheme } from './features/workspace/WorkspaceHeader'
import { ImmersiveBar } from './features/workspace/ImmersiveBar'
import { ApplicationSettings, type ApplicationSettingsSection } from './features/workspace/ApplicationSettings'
import { ApplicationUpdateSettings, useApplicationUpdate } from './features/workspace/ApplicationUpdate'
import { EmptyReaderStage } from './features/workspace/EmptyReaderStage'
import { EmbeddedWebPane } from './features/workspace/EmbeddedWebPane'
import { WorkspaceTabsBar, type ReaderViewMode } from './features/workspace/WorkspaceTabsBar'
import { UsageToastLayer } from './features/workspace/UsageToastLayer'
import {
  isTranslationEngineConfigured,
  loadStoredDocViewModes,
  resolveDocumentViewMode,
  type UnconfiguredEnginePromptState
} from './features/translation/auto-translate'
import { useDualScrollSync } from './features/translation/useDualScrollSync'
import { matchesFormulaPlaceholders } from '../../shared/formula-placeholders'
import { LibraryPanel } from './features/library/LibraryPanel'
import { WebPdfModal } from './features/library/WebPdfModal'
import { extractDroppedWebUrl, hasDraggedWebUrl } from './features/library/web-url-detect'
import { useWebImports, useWebTabs } from './features/library/useWebImports'
import { useLibrary } from './features/library/useLibrary'
import { useOriginalIndex } from './features/library/useOriginalIndex'
import { ReaderToolbar } from './features/reader/ReaderToolbar'
import {
  computeStableTranslationBlockKey,
  refineDocumentHeadersFooters,
  type PageLayoutResult
} from './features/reader/layout-analysis'
import type { PageRect } from './features/reader/pdf-geometry'
import { createBackgroundPdf } from './features/translation/background-pdf'
import { useTranslationJobs } from './features/translation/useTranslationJobs'
import { useManualTranslation } from './features/translation/useManualTranslation'
import { scoreOutlineHeadingMatch, type PdfOutlineItem } from './features/reader/pdf-outline'
import { LazyPdfViewer as PdfViewer } from './features/reader/LazyPdfViewer'
// 标签、内嵌网页和分栏容器在打开首篇 PDF 前也需要布局，文字层样式仍按需加载。
import './features/reader/reader.css'
import type {
  LeftSourceHoverEvent,
  LeftSourceInteractEvent,
  PageBackdropSnapshot,
  ReaderMirrorState,
  ReaderToolbarActions
} from './features/reader/PdfViewer'

const THEME_STORAGE_KEY = 'paperflow:theme'
const DOC_VIEW_MODES_STORAGE_KEY = 'paperflow:doc-view-modes'
const EMPTY_ANNOTATIONS_BY_PAGE: ReadonlyMap<number, readonly AnnotationRecord[]> = new Map()
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

const INITIAL_MIRROR_STATE: ReaderMirrorState = {
  pageCount: 0,
  currentPage: 1,
  scale: 1,
  cropMargins: false,
  estimatedSize: { width: 612, height: 792 },
  pageSizes: {},
  pageInsets: {},
  pageTextStatus: {},
  headerOffsetPx: 0,
  outlineOpen: false,
  searchOpen: false,
  toolbarDisabled: true
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return true
  }
  return target instanceof HTMLElement && target.isContentEditable
}

export default function App(): React.JSX.Element {
  const [ragIndexer] = useState(createDocumentRagIndexer)
  const library = useLibrary(ragIndexer.forgetDocument)
  const { writes } = library
  const originalIndex = useOriginalIndex(library.documents, writes)
  const { loading: libraryLoading, loadError: libraryLoadError, reportNotice: reportLibraryNotice } = library
  const confirmedLibraryLoad = useRef(false)
  useEffect(() => {
    if (libraryLoading || libraryLoadError || confirmedLibraryLoad.current) return
    confirmedLibraryLoad.current = true
    void window.paperflow.confirmLibraryLoaded().then(notice => {
      if (notice) reportLibraryNotice(notice)
    }).catch(() => {})
  }, [libraryLoading, libraryLoadError, reportLibraryNotice])
  const [dropKind, setDropKind] = useState<'files' | 'url' | null>(null)
  const dropActive = dropKind !== null
  const [libraryHidden, setLibraryCollapsed] = useState(false)
  const [immersiveDocument, setImmersiveDocument] = useState<string | null>(null)
  const {
    libraryWidthPx, setLibraryWidthPx, handleLibraryResizerPointerDown, handleLibraryResizerPointerMove, handleLibraryResizerPointerUp
  } = useLibraryWidth()
  const [docViewModes, setDocViewModes] = useState<Record<string, ReaderViewMode>>(() =>
    loadStoredDocViewModes(typeof localStorage !== 'undefined' ? localStorage : null, DOC_VIEW_MODES_STORAGE_KEY)
  )
  const [unconfiguredPrompt, setUnconfiguredPrompt] = useState<UnconfiguredEnginePromptState | null>(null)
  const [autoTranslateRetryTick, setAutoTranslateRetryTick] = useState(0)
  const [scrollSyncLocked, setScrollSyncLocked] = useState(true)
  const [pdfScrollEl, setPdfScrollEl] = useState<HTMLDivElement | null>(null)
  const [translationScrollEl, setTranslationScrollEl] = useState<HTMLDivElement | null>(null)
  const [translationVisiblePages, setTranslationVisiblePages] = useState<{ documentId: string; pages: readonly number[] } | null>(null)
  const [mirrorState, setMirrorState] = useState<ReaderMirrorState>(INITIAL_MIRROR_STATE)
  const [rawLayouts, setRawLayouts] = useState<Map<number, PageLayoutResult>>(() => new Map())
  const [backdrops, setBackdrops] = useState<Map<number, PageBackdropSnapshot>>(() => new Map())
  const [translationsByPage, setTranslationsByPage] = useState<Map<number, Map<string, TranslatedBlockRecord>>>(() => new Map())
  const [batchOptionsOpen, setBatchOptionsOpen] = useState(false)
  const [batchRangeDraft, setBatchRangeDraft] = useState('')
  const [batchSkipReferences, setBatchSkipReferences] = useState(true)
  const [translationExportOpen, setTranslationExportOpen] = useState(false)
  const [exportingTranslation, setExportingTranslation] = useState(false)
  const [translationError, setTranslationError] = useState<string | null>(null)
  const [translationSettings, setTranslationSettings] = useState<TranslationSettings | null>(null)
  const [providerBalance, setProviderBalance] = useState<ProviderBalanceSnapshot | null>(null)
  const [usageSummary, setUsageSummary] = useState<UsageStatsSummary | null>(null)
  const [usageToast, setUsageToast] = useState<UsageToastState | null>(null)
  const [documentScope, setDocumentScope] = useState<DocumentTranslationScope | null>(null)
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null)
  const [exportIncludeNotes, setExportIncludeNotes] = useState(true)
  const [tool, setTool] = useState<'commands' | 'collections' | 'example' | null>(null)
  const [researchDesk, setResearchDesk] = useState<{ seed?: ResearchSeed } | null>(null)
  const [focusReader, setFocusReader] = useState<PaneStudyHandle | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsFocusSection, setSettingsFocusSection] = useState<'default' | 'usage'>('default')
  const [appSettingsSection, setAppSettingsSection] = useState<ApplicationSettingsSection | null>(null)
  const appUpdate = useApplicationUpdate()
  const { shortcuts, handleUpdateShortcut, handleSwapShortcuts, handleResetShortcut, handleResetAllShortcuts } = useShortcuts()
  const [citationOpen, setCitationOpen] = useState(false)
  const [researchProfile, setResearchProfile] = useState<ResearchProfile | null>(null)
  const [onboardingReady, setOnboardingReady] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [backingUp, setBackingUp] = useState(false)
  const [activeLink, setActiveLink] = useState<ActiveSentenceLink | null>(null)
  const [hoveredLink, setHoveredLink] = useState<HoveredSentenceLink | null>(null)
  const activeLinkRef = useRef<ActiveSentenceLink | null>(null)
  activeLinkRef.current = activeLink
  const focusTokenSeqRef = useRef(0)
  const lastCenteredTokenRef = useRef<number | null>(null)
  const nextFocusToken = useCallback((): number => {
    focusTokenSeqRef.current += 1
    return focusTokenSeqRef.current
  }, [])
  const [editingAnnotation, setEditingAnnotation] = useState<{
    paneId: string
    documentId: string
    annotationId: string
  } | null>(null)
  const expectEditingSyncPaneRef = useRef<string | null>(null)
  const [dualSplitRatio, setDualSplitRatio] = useState<number | null>(null)
  const [translationRevision, setTranslationRevision] = useState(0)
  const [chatRequested, setAiChatOpen] = useState(false)
  const [aiChatDockMode, setAiChatDockMode] = useState<AiChatDockMode>('floating')
  const [aiDockMetrics, setAiDockMetrics] = useState<AiChatDockMetrics>({
    open: false,
    dockMode: 'floating',
    drawerExpanded: true,
    dockWidth: 380,
    hasModalOverlay: false
  })
  const autoDockedForWebTabRef = useRef(false)
  const tabs = useWebTabs()
  const { webTabs, activeWebTabId, setActiveWebTabId, pendingWebImports, leaveWebTab, closeWebTabs } = tabs
  const [aiChatDrawerExpanded, setAiChatDrawerExpanded] = useState(true)
  const [aiChatPendingQuote, setAiChatPendingQuote] = useState<string | null>(null)
  const [annotationsByDocId, setAnnotationsByDocId] = useState<Map<string, AnnotationRecord[]>>(() => new Map())
  const [secondarySelection, setSecondarySelection] = useState<PaneSelectionSnapshot | null>(null)
  const [annotationsRequested, setAnnotationsOpen] = useState(false)
  const [savingAnnotation, setSavingAnnotation] = useState(false)
  const [explainState, setExplainState] = useState<ExplainCardState | null>(null)
  const referencePeek = useReferencePeekState()
  const { peekState, peekPinned, setPeekPinned, returnTarget, peekPaneIdRef, dismissPeek, closePeek, resetPeek } = referencePeek
  const [theme, setTheme] = useState<ReadingTheme>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'sepia' || saved === 'dark' ? saved : 'light'
  })
  const [themeMenuOpen, setThemeMenuOpen] = useState(false)
  const themeMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!themeMenuOpen) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (themeMenuRef.current && event.target instanceof Node && !themeMenuRef.current.contains(event.target)) {
        setThemeMenuOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setThemeMenuOpen(false)
    }
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [themeMenuOpen])

  const dragDepthRef = useRef(0)
  const cancelNavigationRef = useRef<(() => void) | null>(null)
  const navigateToPageRef = useRef<((pageNumber: number) => void) | null>(null)
  const analyzePageRef = useRef<((pageNumber: number) => Promise<PageLayoutResult | null>) | null>(null)
  const extractPageTextRef = useRef<((pageNumber: number) => Promise<string | null>) | null>(null)
  const extractCitationSourceRef = useRef<(() => Promise<FirstPageCitationSource | null>) | null>(null)
  const renderRegionPreviewRef = useRef<
    | ((
        pageNumber: number,
        kind: 'figure' | 'table',
        captionBounds?: PageRect,
        obstacleBounds?: readonly PageRect[]
      ) => Promise<string | null>)
    | null
  >(null)
  const outlineRequestIdRef = useRef(0)
  const citationFocusReqIdRef = useRef(0)
  const suppressSyncRef = useRef<(durationMs?: number) => void>(() => {})
  useEffect(() => () => ragIndexer.dispose(), [ragIndexer])
  const toolbarActionsRef = useRef<ReaderToolbarActions | null>(null)
  const paneToolbarRefs = useRef<Map<string, MutableRefObject<ReaderToolbarActions | null>>>(new Map())
  const paneExtractTextRefs = useRef<Map<string, MutableRefObject<((pageNumber: number) => Promise<string | null>) | null>>>(new Map())
  const paneStudyHandlesRef = useRef<Map<string, PaneStudyHandle>>(new Map())
  const loadedAnnotationDocsRef = useRef<Set<string>>(new Set())
  const prefetchedPagesRef = useRef<Set<string>>(new Set())
  const explainRequestIdRef = useRef(0)
  const [pendingHit, setPendingHit] = useState<LibrarySearchHit | null>(null)
  const readerPanelRef = useRef<HTMLElement | null>(null)
  const workspaceRef = useRef<HTMLElement | null>(null)
  const backdropMapRef = useRef<Map<number, PageBackdropSnapshot>>(new Map())
  const queriedCachePagesRef = useRef<Set<number>>(new Set())
  const autoTitleAttemptedRef = useRef<Set<string>>(new Set())
  const autoTranslateRequestedDocumentRef = useRef<string | null>(null)
  const autoTranslateEvaluatedRef = useRef<Set<string>>(new Set())
  const autoTranslateInFlightRef = useRef<Set<string>>(new Set())
  const settingsFromUnconfiguredPromptRef = useRef<string | null>(null)
  const layoutsRef = useRef<Map<number, PageLayoutResult>>(new Map())
  const translationsByPageRef = useRef<Map<number, Map<string, TranslatedBlockRecord>>>(new Map())
  translationsByPageRef.current = translationsByPage

  const selectedDocumentId = library.selected?.id ?? null
  // 临时隐藏面板，不改动用户的宽度、收起状态、分栏布局和阅读视图。
  const immersive = Boolean(immersiveDocument && immersiveDocument === selectedDocumentId && !activeWebTabId)
  const libraryCollapsed = immersive || libraryHidden
  const aiChatOpen = !immersive && chatRequested
  const annotationsOpen = !immersive && annotationsRequested
  useEffect(() => {
    if (!immersive && immersiveDocument) setImmersiveDocument(null)
  }, [immersive, immersiveDocument])
  const selectedDocumentIdRef = useRef<string | null>(selectedDocumentId)
  selectedDocumentIdRef.current = selectedDocumentId
  const viewMode: ReaderViewMode = resolveDocumentViewMode(docViewModes, selectedDocumentId)
  const viewModeRef = useRef<ReaderViewMode>(viewMode)
  viewModeRef.current = viewMode

  const persistDocViewMode = useCallback((docId: string, mode: ReaderViewMode): void => {
    setDocViewModes(prev => {
      if (prev[docId] === mode) return prev
      const next: Record<string, ReaderViewMode> = { ...prev, [docId]: mode }
      try {
        localStorage.setItem(DOC_VIEW_MODES_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 忽略存储配额限制
      }
      return next
    })
  }, [])

  const setViewMode = useCallback(
    (updater: ReaderViewMode | ((curr: ReaderViewMode) => ReaderViewMode), requestPretranslation = false): void => {
      const targetDocId = selectedDocumentIdRef.current
      if (!targetDocId) return
      const nextMode = typeof updater === 'function' ? updater(viewModeRef.current) : updater
      if (nextMode === 'dual' && requestPretranslation) {
        autoTranslateRequestedDocumentRef.current = targetDocId
        setAutoTranslateRetryTick(tick => tick + 1)
      } else if (nextMode !== 'dual') {
        autoTranslateRequestedDocumentRef.current = null
        setUnconfiguredPrompt(null)
      }
      persistDocViewMode(targetDocId, nextMode)
    },
    [persistDocViewMode]
  )

  useEffect(() => {
    if (!batchOptionsOpen && !translationExportOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.translation-toolbar-anchor')) return
      setBatchOptionsOpen(false)
      setTranslationExportOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setBatchOptionsOpen(false)
        setTranslationExportOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [batchOptionsOpen, translationExportOpen])

  const docById = useMemo(() => new Map(library.allDocuments.map(doc => [doc.id, doc])), [library.allDocuments])
  const docByIdRef = useRef(docById)
  docByIdRef.current = docById
  const translationSettingsRef = useRef(translationSettings)
  translationSettingsRef.current = translationSettings
  const providerBalanceRef = useRef(providerBalance)
  providerBalanceRef.current = providerBalance
  const usageSummaryRef = useRef(usageSummary)
  usageSummaryRef.current = usageSummary

  const refreshUsageAndBalance = useCallback(async (opts?: { refreshBalance?: boolean }): Promise<UsageStatsSummary | null> => {
    const [summary, balance] = await Promise.all([
      window.paperflow.getUsageSummary().catch(() => null),
      opts?.refreshBalance !== false ? window.paperflow.getProviderBalance().catch(() => null) : Promise.resolve(null)
    ])
    if (summary) setUsageSummary(summary)
    if (balance) setProviderBalance(balance)
    return summary
  }, [])

  const handleTranslationCompleted = useCallback(
    async (
      docId: string,
      result: TranslatePageResult,
      options?: { suppressToast?: boolean; pageCountOverride?: number }
    ): Promise<void> => {
      setUnconfiguredPrompt(null)
      if (result.balance) {
        setProviderBalance(result.balance)
      }
      const latestSummary = await window.paperflow.getUsageSummary().catch(() => null)
      if (latestSummary) {
        setUsageSummary(latestSummary)
      }
      if (!options?.suppressToast && result.translatedCount > 0) {
        const doc = docByIdRef.current.get(docId)
        setUsageToast(
          buildTranslationCompletionToast({
            result,
            documentTitle: doc?.displayTitle || doc?.originalFilename,
            isBackground: docId !== selectedDocumentIdRef.current,
            settings: translationSettingsRef.current,
            balance: result.balance ?? providerBalanceRef.current,
            usageSummary: latestSummary ?? usageSummaryRef.current,
            pageCountOverride: options?.pageCountOverride
          })
        )
      }
    },
    []
  )

  const handleTranslationErrorToast = useCallback((message: string): void => {
    if (/HTTP 402|余额不足/.test(message)) {
      setUsageToast(buildLowBalanceErrorToast(message))
      void window.paperflow.getProviderBalance().then(setProviderBalance).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!usageToast) return
    const timer = window.setTimeout(() => {
      setUsageToast(null)
    }, 5000)
    return () => window.clearTimeout(timer)
  }, [usageToast])

  const {
    jobs, actions: translationActions, forget: forgetTranslation, translatingPagesByDocId, batchQueuesByDocId,
    failedByDocument, setDocTranslatingPage, setDocBatchQueue, recordPageResult, resetTranslationJobs
  } = useTranslationJobs(
    library.loading || library.loadError ? null : library.allDocuments,
    handleTranslationCompleted, handleTranslationErrorToast
  )
  const translatingPage = selectedDocumentId ? (translatingPagesByDocId[selectedDocumentId] ?? null) : null
  const batchQueue = selectedDocumentId ? (batchQueuesByDocId[selectedDocumentId] ?? null) : null
  const failedPages = selectedDocumentId ? failedByDocument[selectedDocumentId] : undefined

  const clearOtherSecondarySelections = useCallback((exceptPaneId?: string): void => {
    for (const [id, handle] of paneStudyHandlesRef.current.entries()) {
      if (id !== exceptPaneId) {
        handle.clearSelection()
      }
    }
  }, [])

  const resetOpenReaderOverlays = useCallback((): void => {
    setActiveLink(null)
    setHoveredLink(null)
    setSecondarySelection(null)
    clearOtherSecondarySelections()
    setEditingAnnotation(null)
    setExplainState(null)
    resetPeek()
    setBatchOptionsOpen(false)
    setTranslationExportOpen(false)
    setAnnotationsOpen(false)
    setCitationOpen(false)
    setUnconfiguredPrompt(null)
  }, [clearOtherSecondarySelections, resetPeek])

  const beforeOpenDocument = useCallback(() => {
    setPendingHit(null)
    leaveWebTab()
  }, [leaveWebTab])
  const {
    openTabs, openTabIds, setOpenTabIds, resolvedPanes, setSplitPanes,
    primaryPane, primaryPaneId, isCompareMode, isCompareModeRef,
    activePaneItem, activeDocument, activeDocumentId, activeDocumentIdRef, effectiveActivePaneId, setActivePaneId,
    primaryPaneViewMode, effectivePrimaryViewMode, effectiveExpandedPaneId, setExpandedPaneId,
    stageOverflow, splitStageRef, dragHover, setDragHover, syncPrimarySelected,
    lastClosedDocumentId, setLastClosedDocumentId, emptyStageVisitSeq,
    handleOpenDocument, handleOpenInSplit, handleToggleCompareMode, handleCloseTab, handleCloseAllTabs,
    handleChangePaneViewMode, handlePaneResizerPointerDown, handlePaneResizerPointerMove, handlePaneResizerPointerUp,
    handleResetPaneWeights, handlePaneDragOver, handlePaneDragLeave, handlePaneDrop,
    handleTranslationDragOver, handleTranslationDragLeave, handleTranslationDrop
  } = useWorkspacePanes({
    library, docById, viewMode, persistDocViewMode, beforeOpenDocument, leaveWebTab, closeWebTabs, resetOpenReaderOverlays
  })
  const primaryReaderId = isCompareMode && primaryPane ? primaryPane.document.id : selectedDocumentId
  const primaryReaderIdRef = useRef(primaryReaderId)
  primaryReaderIdRef.current = primaryReaderId
  const getPaneToolbarRef = useCallback((paneId: string): MutableRefObject<ReaderToolbarActions | null> => {
    let ref = paneToolbarRefs.current.get(paneId)
    if (!ref) {
      ref = { current: null }
      paneToolbarRefs.current.set(paneId, ref)
    }
    return ref
  }, [])

  const getPaneExtractTextRef = useCallback(
    (paneId: string): MutableRefObject<((pageNumber: number) => Promise<string | null>) | null> => {
      let ref = paneExtractTextRefs.current.get(paneId)
      if (!ref) {
        ref = { current: null }
        paneExtractTextRefs.current.set(paneId, ref)
      }
      return ref
    },
    []
  )

  const handleRegisterStudyHandle = useCallback((paneId: string, handle: PaneStudyHandle | null): void => {
    if (handle) paneStudyHandlesRef.current.set(paneId, handle)
    else paneStudyHandlesRef.current.delete(paneId)
  }, [])

  const handleSecondarySelectionChange = useCallback(
    (paneId: string, selection: PaneSelectionSnapshot | null): void => {
      if (selection) {
        if (expectEditingSyncPaneRef.current === paneId) {
          expectEditingSyncPaneRef.current = null
        } else {
          setEditingAnnotation(null)
        }
        setActiveLink(null)
        clearOtherSecondarySelections(paneId)
        setActivePaneId(paneId)
        setSecondarySelection(selection)
        return
      }
      setEditingAnnotation(prev => (prev?.paneId === paneId ? null : prev))
      setSecondarySelection(prev => (prev?.paneId === paneId ? null : prev))
    },
    [clearOtherSecondarySelections, setActivePaneId]
  )

  useEffect(() => {
    let cancelled = false
    void window.paperflow
      .getTranslationSettings()
      .then(settings => {
        if (!cancelled) setTranslationSettings(settings)
      })
      .catch(() => {})
    void window.paperflow
      .getUsageSummary()
      .then(summary => {
        if (!cancelled) setUsageSummary(summary)
      })
      .catch(() => {})
    void window.paperflow
      .getProviderBalance()
      .then(balance => {
        if (!cancelled) setProviderBalance(balance)
      })
      .catch(() => {})
    void window.paperflow
      .getResearchProfile()
      .then(profile => {
        if (cancelled) return
        setResearchProfile(profile)
        if (!profile || !profile.completed) {
          setOnboardingOpen(true)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setOnboardingReady(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const clearAllBackdrops = useCallback((): void => {
    for (const snap of backdropMapRef.current.values()) {
      snap.bitmap.close()
    }
    backdropMapRef.current.clear()
    setBackdrops(new Map())
  }, [])

  useEffect(() => {
    if (autoTranslateRequestedDocumentRef.current !== selectedDocumentId) autoTranslateRequestedDocumentRef.current = null
    queriedCachePagesRef.current.clear()
    explainRequestIdRef.current += 1
    setRawLayouts(new Map())
    clearAllBackdrops()
    setTranslationsByPage(new Map())
    setBatchOptionsOpen(false)
    setTranslationExportOpen(false)
    setTranslationError(null)
    setUnconfiguredPrompt(null)
    setActiveLink(null)
    setHoveredLink(null)
    lastCenteredTokenRef.current = null
    setEditingAnnotation(null)
    setExplainState(null)
    resetPeek()
    setCitationOpen(false)
    outlineRequestIdRef.current += 1
    citationFocusReqIdRef.current += 1
    setMirrorState(INITIAL_MIRROR_STATE)
    return () => {
      // 切换 PDF 时保留正在后台执行的连续翻译队列，仅清理当前页渲染底图
      clearAllBackdrops()
    }
  }, [selectedDocumentId, clearAllBackdrops, resetPeek])

  const openAnnotationDocIds = useMemo(() => {
    const ids = new Set<string>()
    for (const item of resolvedPanes) {
      ids.add(item.document.id)
    }
    if (selectedDocumentId) {
      ids.add(selectedDocumentId)
    }
    return Array.from(ids)
  }, [resolvedPanes, selectedDocumentId])
  const openAnnotationDocIdsKey = openAnnotationDocIds.join('|')

  useEffect(() => {
    if (library.documents.length === 0) {
      loadedAnnotationDocsRef.current.clear()
      setAnnotationsByDocId(new Map())
      setAnnotationsOpen(false)
      return
    }
    const validIds = new Set(library.documents.map(d => d.id))
    for (const cachedId of Array.from(loadedAnnotationDocsRef.current)) {
      if (!validIds.has(cachedId)) {
        loadedAnnotationDocsRef.current.delete(cachedId)
      }
    }
    for (const docId of openAnnotationDocIds) {
      if (loadedAnnotationDocsRef.current.has(docId)) continue
      loadedAnnotationDocsRef.current.add(docId)
      void window.paperflow
        .listAnnotations(docId)
        .then(items => {
          setAnnotationsByDocId(prev => {
            const next = new Map(prev)
            next.set(docId, items)
            return next
          })
        })
        .catch(() => {
          loadedAnnotationDocsRef.current.delete(docId)
          // 无法加载批注矩形时仍提供按页定位。
          setPendingHit(hit => hit?.documentId === docId ? { ...hit, annotationId: undefined } : hit)
        })
    }
  }, [openAnnotationDocIds, openAnnotationDocIdsKey, library.documents])

  useEffect(() => {
    setSecondarySelection(prev => {
      if (!prev) return prev
      const match = resolvedPanes.find(r => r.pane.id === prev.paneId)
      if (!match || match.document.id !== prev.documentId) {
        return null
      }
      return prev
    })
  }, [resolvedPanes])

  const activeDocFolderId = activeDocument?.folderId ?? null

  const refreshDocumentScope = useCallback(async (docId: string | null): Promise<void> => {
    if (!docId) {
      setDocumentScope(null)
      return
    }
    try {
      const scope = await window.paperflow.getDocumentTranslationScope(docId)
      if (activeDocumentIdRef.current === docId) {
        setDocumentScope(scope)
      }
    } catch {
      if (activeDocumentIdRef.current === docId) {
        setDocumentScope(null)
      }
    }
  }, [activeDocumentIdRef])

  useEffect(() => {
    void refreshDocumentScope(activeDocumentId)
  }, [activeDocumentId, activeDocFolderId, library.folders, refreshDocumentScope])

  const selectedDocForAutoTitle = library.selected
  useEffect(() => {
    if (!selectedDocForAutoTitle) return
    const docId = selectedDocForAutoTitle.id
    if (autoTitleAttemptedRef.current.has(docId)) return
    const defaultStem =
      selectedDocForAutoTitle.originalFilename.replace(/\.pdf$/i, '') ||
      selectedDocForAutoTitle.originalFilename
    if (
      selectedDocForAutoTitle.displayTitle !== defaultStem ||
      !isLikelyMessyAcademicFilename(defaultStem)
    ) {
      return
    }
    autoTitleAttemptedRef.current.add(docId)
    let cancelled = false
    void (async () => {
      try {
        const bytes = await window.paperflow.readPdfBytes(docId)
        if (cancelled || selectedDocumentIdRef.current !== docId) return
        const detected = await extractTitleFromPdfBytes(bytes, selectedDocForAutoTitle.displayTitle)
        if (cancelled || selectedDocumentIdRef.current !== docId || !detected) return
        await library.renameDocument(docId, detected)
      } catch {
        // 无法识别标题时保留原文件名
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDocForAutoTitle?.id])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem(THEME_STORAGE_KEY, theme)
    void window.paperflow?.setWindowTheme?.(theme).catch(() => {})
  }, [theme])

  const updateLocalProgress = library.updateLocalProgress

  useEffect(() => {
    return window.paperflow.onTranslationProgress(event => {
      if (!jobs.acceptProgress(event) || selectedDocumentIdRef.current !== event.documentId || event.items.length === 0) return
      setTranslationsByPage(prev => mergePageTranslationRecords(prev, event.pageNumber, event.items))
    })
  }, [jobs])

  const layouts = useMemo(() => refineDocumentHeadersFooters(rawLayouts), [rawLayouts])
  layoutsRef.current = layouts

  const handlePageLayout = useCallback((pageNumber: number, result: PageLayoutResult | null): void => {
    if (!result) return
    const docId = primaryReaderIdRef.current
    if (docId && writes.canIndex(docId)) {
      ragIndexer.indexAnalyzedPage(docId, pageNumber, result)
    }
    setRawLayouts(prev => {
      if (isSamePageLayout(prev.get(pageNumber), result)) {
        return prev
      }
      const next = new Map(prev)
      next.set(pageNumber, result)
      return next
    })
  }, [ragIndexer, writes])

  const handlePageBackdrop = useCallback((pageNumber: number, snapshot: PageBackdropSnapshot | null): void => {
    const existing = backdropMapRef.current.get(pageNumber)
    if (existing && existing.bitmap !== snapshot?.bitmap) {
      existing.bitmap.close()
    }
    if (snapshot) {
      backdropMapRef.current.set(pageNumber, snapshot)
    } else {
      backdropMapRef.current.delete(pageNumber)
    }
    setBackdrops(new Map(backdropMapRef.current))
  }, [])

  const loadPageCache = useCallback(async (documentId: string, pageNumber: number): Promise<void> => {
    const settingsSignal = jobs.settingsSignal
    try {
      const records = await window.paperflow.getPageTranslations(documentId, pageNumber)
      if (settingsSignal.aborted || selectedDocumentIdRef.current !== documentId || records.length === 0) return
      setTranslationsByPage(prev => mergePageTranslationRecords(prev, pageNumber, records))
    } catch {
      // 忽略页面切换瞬间的缓存读取错误
    }
  }, [jobs])

  const invalidateTranslationSession = useCallback(() => {
    resetTranslationJobs()
    prefetchedPagesRef.current.clear()
    queriedCachePagesRef.current.clear()
    autoTranslateInFlightRef.current.clear()
    translationsByPageRef.current = new Map()
    setTranslationsByPage(translationsByPageRef.current)
    setTranslationRevision(r => r + 1)
  }, [resetTranslationJobs])

  const handleTranslationVisiblePages = useCallback((pages: readonly number[]): void => {
    if (!selectedDocumentId || selectedDocumentIdRef.current !== selectedDocumentId) return
    setTranslationVisiblePages(previous =>
      previous?.documentId === selectedDocumentId && previous.pages.length === pages.length &&
      previous.pages.every((page, index) => page === pages[index])
        ? previous : { documentId: selectedDocumentId, pages }
    )
  }, [selectedDocumentId])

  const visibleTranslationPages = translationVisiblePages?.documentId === selectedDocumentId
    ? translationVisiblePages.pages : undefined

  useEffect(() => {
    if (!selectedDocumentId || !visibleTranslationPages || effectivePrimaryViewMode === 'source') return
    for (const pageNumber of visibleTranslationPages) {
      if (queriedCachePagesRef.current.has(pageNumber)) continue
      queriedCachePagesRef.current.add(pageNumber)
      void loadPageCache(selectedDocumentId, pageNumber)
    }
  }, [selectedDocumentId, visibleTranslationPages, effectivePrimaryViewMode, loadPageCache, translationRevision])

  // 预读邻近页 SQLite 缓存
  useEffect(() => {
    if (!selectedDocumentId || mirrorState.pageCount <= 0) return
    const minPage = Math.max(1, mirrorState.currentPage - 1)
    const maxPage = Math.min(mirrorState.pageCount, mirrorState.currentPage + 1)
    for (let p = minPage; p <= maxPage; p += 1) {
      if (!queriedCachePagesRef.current.has(p)) {
        queriedCachePagesRef.current.add(p)
        void loadPageCache(selectedDocumentId, p)
      }
    }
  }, [selectedDocumentId, mirrorState.currentPage, mirrorState.pageCount, loadPageCache, translationRevision])

  const { handleTranslatePage, handleRetranslateBlock, retranslatingBlockKeys } = useManualTranslation({
    actions: translationActions, documentId: selectedDocumentId, documentIdRef: selectedDocumentIdRef,
    layoutsRef, translationsByPageRef, setTranslationsByPage, setTranslationError, loadPageCache
  })
  const handleCancelTranslation = useCallback(() => {
    if (selectedDocumentIdRef.current) translationActions.cancel(selectedDocumentIdRef.current)
  }, [translationActions])

  const handleEditBlockTranslation = useCallback(
    async (pageNumber: number, blockKey: string, sourceHash: string, translatedText: string): Promise<void> => {
      const targetDocumentId = selectedDocumentIdRef.current
      if (!targetDocumentId) return
      const source = buildSingleBlockTranslationInput(layoutsRef.current.get(pageNumber), blockKey)
      if (source?.sourceHash === sourceHash && !matchesFormulaPlaceholders(source.sourceText, translatedText)) {
        throw new Error('请保留译文中的所有公式占位符。')
      }
      const settingsSignal = jobs.settingsSignal
      const updated = await window.paperflow.updateBlockTranslation({
        documentId: targetDocumentId,
        pageNumber,
        blockId: blockKey,
        sourceHash,
        translatedText
      })
      if (settingsSignal.aborted || selectedDocumentIdRef.current !== targetDocumentId) return
      setTranslationsByPage(prev => mergePageTranslationRecords(prev, pageNumber, [updated]))
    },
    [jobs]
  )

  const readingPageRef = useRef<{ documentId: string; page: number } | null>(null)
  useEffect(() => {
    if (activeWebTabId || readingPageRef.current?.documentId !== activeDocumentId) readingPageRef.current = null
  }, [activeWebTabId, activeDocumentId])
  const handleTranslateBatch = useBatchTranslation({
    selectedDocumentId, totalPageCount: mirrorState.pageCount, selectedDocumentIdRef, readingPageRef, layoutsRef,
    translationsByPageRef, analyzePageRef, handlePageLayout, setTranslationsByPage, setTranslationError,
    setBatchOptionsOpen, handleTranslationCompleted, handleTranslationErrorToast,
    reportNotice: library.reportNotice, reportError: library.reportError,
    jobs, setDocBatchQueue, setDocTranslatingPage, recordPageResult
  })
  const center = useTranslationTasks(
    library.loading || library.loadError ? null : library.documents, translationSettings, translationActions, handleTranslateBatch
  )
  const taskOwnsSelection = selectedDocumentId !== null && center.outstanding.has(selectedDocumentId)

  const handleExportTranslationDocument = useCallback(
    async (format: TranslationExportFormat): Promise<void> => {
      const targetDoc = library.selected
      if (!targetDoc || exportingTranslation) return
      setTranslationExportOpen(false)
      setExportingTranslation(true)
      const background = createBackgroundPdf(targetDoc.id)
      try {
        const cachedPages = await window.paperflow.listDocumentTranslations(targetDoc.id)
        const totalTranslated = cachedPages.reduce((sum, page) => sum + page.items.length, 0)
        if (totalTranslated === 0) {
          library.reportNotice('当前文献暂无已翻译内容，请先翻译至少一页再导出。')
          return
        }

        const pagePayload: ExportTranslationPage[] = []
        for (const cachedPage of cachedPages) {
          let layout: PageLayoutResult | undefined =
            selectedDocumentIdRef.current === targetDoc.id ? layoutsRef.current.get(cachedPage.pageNumber) : undefined
          if (!layout && selectedDocumentIdRef.current === targetDoc.id && analyzePageRef.current) {
            layout = (await analyzePageRef.current(cachedPage.pageNumber)) ?? undefined
          }
          if (!layout) {
            layout = (await background.analyze(cachedPage.pageNumber)) ?? undefined
          }

          const byBlockId = new Map(cachedPage.items.map(item => [item.blockId, item]))
          const blocks: ExportTranslationPageBlock[] = []
          if (layout) {
            for (const block of buildPageTranslationInputs(layout)) {
              const matched = byBlockId.get(block.blockId)
              const translatedText =
                isUsableTranslation(matched, block.sourceHash, block.sourceText)
                  ? matched.translatedText.trim()
                  : null
              blocks.push({
                kind: block.kind,
                sourceText: block.sourceText,
                translatedText
              })
            }
          }
          if (blocks.length === 0) {
            for (const item of cachedPage.items) {
              if (!item.translatedText.trim()) continue
              blocks.push({
                kind: 'paragraph',
                sourceText: '',
                translatedText: item.translatedText.trim()
              })
            }
          }
          if (blocks.some(b => Boolean(b.translatedText))) {
            pagePayload.push({ pageNumber: cachedPage.pageNumber, blocks })
          }
        }

        if (pagePayload.length === 0) {
          library.reportNotice('当前文献暂无匹配原文版面的已翻译内容。')
          return
        }

        const res = await window.paperflow.exportTranslationDocument({
          documentId: targetDoc.id,
          title: targetDoc.displayTitle || targetDoc.originalFilename.replace(/\.pdf$/i, ''),
          format,
          pages: pagePayload
        })
        if (!res.canceled && res.fileName) {
          library.reportNotice(`已导出译文文件「${res.fileName}」（共 ${res.pageCount} 页）`)
        }
      } catch (err: unknown) {
        library.reportError(err instanceof Error ? err.message : '导出译文失败，请重试。')
      } finally {
        await background.destroy()
        setExportingTranslation(false)
      }
    },
    [library, exportingTranslation]
  )

  const { prefetchNextPage, handlePrefetchNextPageChange, previewOffer, answerPreview } = useTranslationPreview({
    taskOwnsSelection,
    selectedDocumentId, selectedDocumentIdRef, docByIdRef, mirrorState, viewMode, viewModeRef,
    isCompareMode, isCompareModeRef, layouts, layoutsRef, analyzePageRef, translationsByPage,
    translationsByPageRef, translationSettings, translatingPagesByDocId, batchQueuesByDocId, failedPages,
    prefetchedPagesRef, autoTranslateRequestedDocumentRef, autoTranslateEvaluatedRef, autoTranslateInFlightRef,
    autoTranslateRetryTick, setUnconfiguredPrompt, jobs, handlePageLayout, handleTranslateBatch,
    setTranslationsByPage, setTranslationError, handleTranslationCompleted, handleTranslationErrorToast
  })

  const handleLeftSourceInteract = useCallback(
    (event: LeftSourceInteractEvent): void => {
      setEditingAnnotation(null)
      const step = reduceLeftSourceInteract(activeLinkRef.current, event, layouts, nextFocusToken)
      if (step.kind === 'noop') return
      if (step.kind === 'clear') {
        activeLinkRef.current = null
        setActiveLink(null)
        return
      }
      clearOtherSecondarySelections()
      setSecondarySelection(null)
      setActivePaneId(primaryPaneId)
      if (step.kind === 'set') {
        activeLinkRef.current = step.link
        setActiveLink(step.link)
      }
    },
    [layouts, clearOtherSecondarySelections, primaryPaneId, nextFocusToken, setActivePaneId]
  )

  const handleRightSentenceSelect = useCallback(
    (selection: TargetSentenceSelection | null): void => {
      setEditingAnnotation(null)
      if (!selection) {
        activeLinkRef.current = null
        setActiveLink(null)
        return
      }
      clearOtherSecondarySelections()
      setSecondarySelection(null)
      setActivePaneId(primaryPaneId)
      const step = reduceRightSentenceSelect(activeLinkRef.current, selection, nextFocusToken)
      if (step.kind === 'clear') {
        activeLinkRef.current = null
        setActiveLink(null)
      } else if (step.kind === 'set') {
        activeLinkRef.current = step.link
        setActiveLink(step.link)
      }
    },
    [clearOtherSecondarySelections, primaryPaneId, nextFocusToken, setActivePaneId]
  )

  const handleLeftSourceHover = useCallback((event: LeftSourceHoverEvent | null): void => {
    if (!event) {
      setHoveredLink(prev => (prev?.origin === 'left' ? null : prev))
      return
    }
    const next = resolveLeftSourceHover(event, layoutsRef.current)
    setHoveredLink(prev => {
      if (!next) return prev?.origin === 'left' ? null : prev
      return sameHoveredSentenceLink(prev, next) ? prev : next
    })
  }, [])

  const handleRightSentenceHover = useCallback((hover: TargetSentenceHover | null): void => {
    if (!hover) {
      setHoveredLink(prev => (prev?.origin === 'right' ? null : prev))
      return
    }
    const next = resolveRightSentenceHover(hover)
    setHoveredLink(prev => {
      if (!next) return prev?.origin === 'right' ? null : prev
      return sameHoveredSentenceLink(prev, next) ? prev : next
    })
  }, [])

  const activeSentenceIds = useMemo(() => new Set(activeLink?.sentenceIds ?? []), [activeLink])
  const translationActivePageNumber =
    activeLink && !activeLink.suppressRightOverlay ? activeLink.pageNumber : null
  const translationActiveSentenceIds =
    activeLink && !activeLink.suppressRightOverlay ? activeSentenceIds : EMPTY_STRING_SET
  const hoveredSentenceIds = useMemo(() => new Set(hoveredLink?.sentenceIds ?? []), [hoveredLink])
  const hoveredSourceSentence = useMemo(
    () => computeVisibleHoveredSourceSentence(hoveredLink, activeLink, layouts),
    [hoveredLink, activeLink, layouts]
  )
  const activeSourceSentence = useMemo(
    () =>
      activeLink && !activeLink.suppressLeftOverlay
        ? {
            pageNumber: activeLink.pageNumber,
            rects:
              activeLink.sentenceRects && activeLink.sentenceRects.length > 0
                ? activeLink.sentenceRects
                : activeLink.sourceRects
          }
        : null,
    [activeLink]
  )

  const activeAnnotations = useMemo(
    () => (activeDocumentId ? annotationsByDocId.get(activeDocumentId) ?? [] : []),
    [annotationsByDocId, activeDocumentId]
  )

  const annotationsByPageByDocId = useMemo(() => {
    const docMap = new Map<string, Map<number, AnnotationRecord[]>>()
    for (const [docId, items] of annotationsByDocId.entries()) {
      docMap.set(docId, annotationsByPage(items))
    }
    return docMap
  }, [annotationsByDocId])

  const primaryAnnotationsByPage =
    (primaryPane ? annotationsByPageByDocId.get(primaryPane.document.id) : undefined) ?? EMPTY_ANNOTATIONS_BY_PAGE

  const mirrorStateRef = useRef(mirrorState)
  mirrorStateRef.current = mirrorState
  const pdfScrollElRef = useRef(pdfScrollEl)
  pdfScrollElRef.current = pdfScrollEl
  const translationScrollElRef = useRef(translationScrollEl)
  translationScrollElRef.current = translationScrollEl
  const effectivePrimaryViewModeRef = useRef(effectivePrimaryViewMode)
  effectivePrimaryViewModeRef.current = effectivePrimaryViewMode
  const primaryPaneIdRef = useRef(primaryPaneId)
  primaryPaneIdRef.current = primaryPaneId
  const handlePageLayoutRef = useRef(handlePageLayout)
  handlePageLayoutRef.current = handlePageLayout
  const handleRetranslateBlockRef = useRef(handleRetranslateBlock)
  handleRetranslateBlockRef.current = handleRetranslateBlock
  const resolvedPanesRef = useRef(resolvedPanes)
  resolvedPanesRef.current = resolvedPanes

  const navigatePrimaryReader = useCallback((pageNumber: number): void => {
    cancelActiveContainerAnimations(pdfScrollElRef.current, translationScrollElRef.current)
    navigateToPageRef.current?.(pageNumber)
    if (effectivePrimaryViewModeRef.current === 'translation') {
      translationScrollElRef.current
        ?.querySelector<HTMLElement>(`.translation-page[data-page-number="${pageNumber}"]`)
        ?.scrollIntoView({ block: 'start' })
    }
  }, [])

  const handleTranslationCurrentPage = useCallback((pageNumber: number): void => {
    if (effectivePrimaryViewModeRef.current === 'translation' && mirrorStateRef.current.currentPage !== pageNumber) {
      navigateToPageRef.current?.(pageNumber)
    }
  }, [])

  const resolvePaneHandle = useCallback((paneId: string): PaneStudyHandle | null => {
    const primaryId = primaryPaneIdRef.current
    if (paneId === primaryId || (!paneId && selectedDocumentIdRef.current)) {
      const docId = primaryReaderIdRef.current
      if (!docId) return null
      return {
        paneId: primaryId,
        // 与副栏一样实时读取，避免上一文献的索引任务在换栏后继续读取新页面。
        get documentId() {
          return primaryReaderIdRef.current ?? ''
        },
        getPageNumber: () => mirrorStateRef.current.currentPage,
        getScale: () => mirrorStateRef.current.scale,
        restorePosition: position => {
          toolbarActionsRef.current?.restorePosition(position)
          restoreTranslatedScroll(position, () => primaryReaderIdRef.current, () => translationScrollElRef.current)
        },
        getPageCount: () => mirrorStateRef.current.pageCount,
        getViewMode: () => effectivePrimaryViewModeRef.current,
        getScrollSyncLocked: () => scrollSyncLockedRef.current,
        getLayouts: () => layoutsRef.current,
        getTranslationsByPage: () => translationsByPageRef.current,
        getScrollElements: () => ({
          pdf: pdfScrollElRef.current,
          translation: translationScrollElRef.current
        }),
        extractCurrentPageText: async () => {
          const fn = extractPageTextRef.current
          if (!fn) return null
          return fn(mirrorStateRef.current.currentPage)
        },
        extractPageText: async pageNumber => {
          const fn = extractPageTextRef.current
          if (!fn) return null
          return fn(pageNumber)
        },
        analyzePage: async pageNumber => {
          const fn = analyzePageRef.current
          if (!fn) return null
          return fn(pageNumber)
        },
        extractCitationSource: async () => {
          const fn = extractCitationSourceRef.current
          if (!fn) return null
          return fn()
        },
        renderRegionPreview: async (pageNumber, kind, captionBounds, obstacleBounds) => {
          const fn = renderRegionPreviewRef.current
          if (!fn) return null
          return fn(pageNumber, kind, captionBounds, obstacleBounds)
        },
        navigateToPage: navigatePrimaryReader,
        focusCitation: async (citation, matchedQuoteText, cancelled) => {
          const reqId = ++citationFocusReqIdRef.current
          await executeCitationFocus({
            citation,
            matchedQuoteText,
            getDocumentId: () => resolvedPanesRef.current[0]?.document.id ?? selectedDocumentIdRef.current,
            getViewMode: () => effectivePrimaryViewModeRef.current,
            getScrollSyncLocked: () => scrollSyncLockedRef.current,
            getLayouts: () => layoutsRef.current,
            getScrollElements: () => ({
              pdf: pdfScrollElRef.current,
              translation: translationScrollElRef.current
            }),
            analyzePage: async page => (analyzePageRef.current ? analyzePageRef.current(page) : null),
            applyAnalyzedLayout: (page, layout) => handlePageLayoutRef.current(page, layout),
            navigateLeftToPage: page => navigateToPageRef.current?.(page),
            getScale: () => mirrorStateRef.current.scale,
            setScale: (next, opts) => toolbarActionsRef.current?.setScale(next, opts),
            onBeforeLeftScroll: () => cancelNavigationRef.current?.(),
            onSuppressDualSync: durationMs => suppressSyncRef.current(durationMs),
            nextFocusToken,
            onSetActiveLink: link => {
              setSecondarySelection(null)
              clearOtherSecondarySelections()
              activeLinkRef.current = link
              setActiveLink(link)
            },
            isStale: () => citationFocusReqIdRef.current !== reqId || Boolean(cancelled?.())
          })
        },
        highlightAnnotation: annotation => {
          const layout = layoutsRef.current.get(annotation.pageNumber)
          let resolvedSentenceIds = [...annotation.sentenceIds]
          const matchedBlockKeys = new Set<string>()
          const matchedSentenceRects: PageRect[] = []
          if (layout && resolvedSentenceIds.length === 0 && annotation.rects.length > 0) {
            const recovered = matchSelectionRegionsToSentences(
              new Map([[annotation.pageNumber, layout]]),
              annotation.rects.map(rect => ({ pageNumber: annotation.pageNumber, rect })),
              annotation.quoteText
            )
            if (recovered && recovered.sentenceIds.length > 0) {
              resolvedSentenceIds = [...recovered.sentenceIds]
            } else {
              const firstRect = annotation.rects[0]
              const hit = hitTestPageSentence(
                layout,
                { x: firstRect.x + firstRect.width / 2, y: firstRect.y + firstRect.height / 2 },
                18
              )
              if (hit) resolvedSentenceIds = [hit.sentence.id]
            }
          }
          if (layout && resolvedSentenceIds.length > 0) {
            const targetIds = new Set(resolvedSentenceIds)
            for (const block of layout.blocks) {
              if (block.sentences.some(sentence => targetIds.has(sentence.id))) {
                matchedBlockKeys.add(computeStableTranslationBlockKey(block))
              }
            }
            for (const sentence of layout.sentences) {
              if (targetIds.has(sentence.id) && sentence.rects.length > 0) {
                matchedSentenceRects.push(...sentence.rects)
              }
            }
          }
          setSecondarySelection(null)
          clearOtherSecondarySelections()
          setActiveLink({
            pageNumber: annotation.pageNumber,
            sentenceIds: resolvedSentenceIds,
            blockKeys: Array.from(matchedBlockKeys),
            sourceRects: annotation.rects.map(({ x, y, width, height }) => ({ x, y, width, height })),
            sentenceRects: matchedSentenceRects.length > 0 ? matchedSentenceRects : undefined,
            selectedText: annotation.quoteText,
            origin: 'right',
            suppressLeftOverlay: false
          })
        },
        syncPostHighlightSentence: info => {
          setSecondarySelection(null)
          clearOtherSecondarySelections()
          setActiveLink({
            pageNumber: info.pageNumber,
            sentenceIds: info.sentenceIds,
            blockKeys: info.blockKeys,
            sourceRects: info.sourceRects,
            sentenceRects: info.sentenceRects.length > 0 ? info.sentenceRects : undefined,
            selectedText: info.selectedText,
            origin: 'left',
            suppressLeftOverlay: true,
            suppressRightOverlay: info.sentenceIds.length > 0
          })
        },
        clearSelection: () => {
          setActiveLink(null)
        },
        applyAnalyzedLayout: (pageNumber, layout) => {
          handlePageLayoutRef.current(pageNumber, layout)
        },
        retranslateBlock: async (pageNumber, blockKey) => {
          await handleRetranslateBlockRef.current(pageNumber, blockKey)
        }
      }
    }
    return paneStudyHandlesRef.current.get(paneId) ?? null
  }, [clearOtherSecondarySelections, navigatePrimaryReader, nextFocusToken])

  const primarySelection = useMemo((): PaneSelectionSnapshot | null => {
    if (!activeLink || !selectedDocumentId) return null
    const hasSelectedText = Boolean(activeLink.selectedText?.trim()) && activeLink.sourceRects.length > 0
    if (activeLink.sentenceIds.length === 0 && !hasSelectedText) return null
    const layout = layouts.get(activeLink.pageNumber)
    if (!layout && !hasSelectedText) return null
    const selectedSentences = layout ? layout.sentences.filter(sentence => activeSentenceIds.has(sentence.id)) : []
    if (selectedSentences.length === 0 && !hasSelectedText) return null

    const sentenceQuote = selectedSentences
      .map(sentence => sentence.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    const quoteText = activeLink.selectedText?.trim() || sentenceQuote
    if (!quoteText) return null

    const blockKeySet = new Set(activeLink.blockKeys)
    const matchedBlocks = layout
      ? layout.blocks.filter(block => blockKeySet.has(computeStableTranslationBlockKey(block)))
      : []
    const contextText =
      matchedBlocks
        .map(block => getBlockPlainText(block))
        .filter(Boolean)
        .join('\n') ||
      sentenceQuote ||
      quoteText

    const isFormulaLikely =
      selectedSentences.some(sentence => sentence.blockKind === 'formula') ||
      matchedBlocks.some(block => block.kind === 'formula' || Boolean(block.inlineFormulas?.length))
    const isFormulaBlockOnly =
      selectedSentences.length > 0 && selectedSentences.every(sentence => sentence.blockKind === 'formula')

    return {
      paneId: primaryPaneId,
      documentId: selectedDocumentId,
      pageNumber: activeLink.pageNumber,
      quoteText,
      contextText,
      isFormulaLikely,
      isFormulaBlockOnly,
      interaction: activeLink.interaction,
      committed: activeLink.committed,
      origin: activeLink.origin,
      additionalPages: activeLink.additionalPages,
      sentenceIds: activeLink.sentenceIds,
      blockKeys: activeLink.blockKeys,
      sourceRects: activeLink.sourceRects
    }
  }, [activeLink, selectedDocumentId, layouts, activeSentenceIds, primaryPaneId])

  const effectiveSelection = secondarySelection ?? primarySelection

  const selectionCompanion = useMemo((): SelectionCompanionState | null => {
    if (!effectiveSelection) return null
    return {
      pageNumber: effectiveSelection.pageNumber,
      quoteText: effectiveSelection.quoteText,
      contextText: effectiveSelection.contextText,
      isFormulaLikely: effectiveSelection.isFormulaLikely
    }
  }, [effectiveSelection])

  const quickTranslate = useQuickTranslate({
    effectiveSelection,
    targetLanguage: translationSettings?.targetLanguage,
    suppressed: Boolean(
      activeWebTabId || settingsOpen || appSettingsSection || editingAnnotation || explainState || peekState
    ),
    resolvePaneHandle
  })

  const quickTranslateContainerBounds = useMemo((): QuickTranslateContainerBounds | null => {
    if (!quickTranslate.state) return null
    const rect = workspaceRef.current?.getBoundingClientRect()
    const leftBase = rect ? rect.left : 0
    const sidebarOffset = libraryCollapsed ? 0 : libraryWidthPx
    const leftDockOffset =
      aiDockMetrics.open && aiDockMetrics.dockMode === 'dock-left' && aiDockMetrics.drawerExpanded
        ? aiDockMetrics.dockWidth
        : 0
    const rightDockOffset =
      aiDockMetrics.open && aiDockMetrics.dockMode === 'dock-right' && aiDockMetrics.drawerExpanded
        ? aiDockMetrics.dockWidth
        : 0
    return {
      left: leftBase + sidebarOffset + leftDockOffset,
      top: rect ? rect.top : 48,
      right: (rect ? rect.right : window.innerWidth) - rightDockOffset,
      bottom: rect ? rect.bottom : window.innerHeight
    }
  }, [quickTranslate.state, libraryCollapsed, libraryWidthPx, aiDockMetrics])

  const activeEditingAnnotation = useMemo(() => {
    if (!editingAnnotation) return null
    const list = annotationsByDocId.get(editingAnnotation.documentId)
    return list?.find(item => item.id === editingAnnotation.annotationId) ?? null
  }, [annotationsByDocId, editingAnnotation])

  const handlePaneAnnotationClick = useCallback(
    (paneId: string, annotation: AnnotationRecord): void => {
      const paneHandle = resolvePaneHandle(paneId)
      const paneLayouts = paneHandle?.getLayouts()
      const pageLayout = paneLayouts?.get(annotation.pageNumber)

      let resolvedSentenceIds = [...annotation.sentenceIds]
      const matchedBlockKeys = new Set<string>()
      const matchedSentenceRects: PageRect[] = []
      if (resolvedSentenceIds.length === 0 && paneLayouts && annotation.rects.length > 0) {
        const recovered = matchSelectionRegionsToSentences(
          paneLayouts,
          annotation.rects.map(rect => ({ pageNumber: annotation.pageNumber, rect })),
          annotation.quoteText
        )
        if (recovered && recovered.sentenceIds.length > 0) {
          resolvedSentenceIds = [...recovered.sentenceIds]
          for (const key of recovered.blockKeys) matchedBlockKeys.add(key)
        } else if (pageLayout) {
          const firstRect = annotation.rects[0]
          const hit = hitTestPageSentence(
            pageLayout,
            { x: firstRect.x + firstRect.width / 2, y: firstRect.y + firstRect.height / 2 },
            18
          )
          if (hit) {
            resolvedSentenceIds = [hit.sentence.id]
            matchedBlockKeys.add(hit.blockKey)
          }
        }
      }
      if (pageLayout && resolvedSentenceIds.length > 0) {
        const targetIds = new Set(resolvedSentenceIds)
        for (const block of pageLayout.blocks) {
          if (block.sentences.some(sentence => targetIds.has(sentence.id))) {
            matchedBlockKeys.add(computeStableTranslationBlockKey(block))
          }
        }
        for (const sentence of pageLayout.sentences) {
          if (targetIds.has(sentence.id) && sentence.rects.length > 0) {
            matchedSentenceRects.push(...sentence.rects)
          }
        }
      }

      if (paneId !== primaryPaneId) {
        setActiveLink(null)
        expectEditingSyncPaneRef.current = paneId
      } else {
        setSecondarySelection(null)
      }
      clearOtherSecondarySelections(paneId)
      setActivePaneId(paneId)

      paneHandle?.syncPostHighlightSentence({
        pageNumber: annotation.pageNumber,
        sentenceIds: resolvedSentenceIds,
        blockKeys: Array.from(matchedBlockKeys),
        sourceRects: annotation.rects.map(({ x, y, width, height }) => ({ x, y, width, height })),
        sentenceRects: matchedSentenceRects,
        selectedText: annotation.quoteText
      })
      setEditingAnnotation({
        paneId,
        documentId: annotation.documentId,
        annotationId: annotation.id
      })
    },
    [resolvePaneHandle, primaryPaneId, clearOtherSecondarySelections, setActivePaneId]
  )

  const handleCreateHighlight = useCallback(
    async (color: AnnotationColor, note?: string): Promise<void> => {
      if (!effectiveSelection || !selectionCompanion) return
      const targetDocumentId = effectiveSelection.documentId
      const paneHandle = resolvePaneHandle(effectiveSelection.paneId)
      const paneLayouts = paneHandle?.getLayouts()
      const pageLayout = paneLayouts?.get(effectiveSelection.pageNumber)

      let resolvedSentenceIds = [...effectiveSelection.sentenceIds]
      let resolvedBlockKeys = [...effectiveSelection.blockKeys]
      if (resolvedSentenceIds.length === 0 && paneLayouts && effectiveSelection.sourceRects.length > 0) {
        const recovered = matchSelectionRegionsToSentences(
          paneLayouts,
          effectiveSelection.sourceRects.map(rect => ({
            pageNumber: effectiveSelection.pageNumber,
            rect
          })),
          selectionCompanion.quoteText
        )
        if (recovered && recovered.sentenceIds.length > 0) {
          resolvedSentenceIds = [...recovered.sentenceIds]
          resolvedBlockKeys = [...recovered.blockKeys]
        } else if (pageLayout) {
          const firstRect = effectiveSelection.sourceRects[0]
          const hit = hitTestPageSentence(
            pageLayout,
            { x: firstRect.x + firstRect.width / 2, y: firstRect.y + firstRect.height / 2 },
            18
          )
          if (hit) {
            resolvedSentenceIds = [hit.sentence.id]
            resolvedBlockKeys = [hit.blockKey]
          }
        }
      }

      const resolvedSentenceRects: PageRect[] = []
      if (pageLayout && resolvedSentenceIds.length > 0) {
        const idSet = new Set(resolvedSentenceIds)
        for (const sentence of pageLayout.sentences) {
          if (idSet.has(sentence.id) && sentence.rects.length > 0) {
            resolvedSentenceRects.push(...sentence.rects)
          }
        }
      }

      setSavingAnnotation(true)
      try {
        const exactRects = effectiveSelection.sourceRects.map(({ x, y, width, height }) => ({ x, y, width, height }))
        if ((effectiveSelection.additionalPages?.length ?? 0) > 63 || selectionCompanion.quoteText.length > 64000) {
          throw new Error('单条批注最多包含 64 页、64000 个字符，请分段选择。')
        }
        if (!effectiveSelection.additionalPages?.length && selectionCompanion.quoteText.length > 4000) {
          throw new Error('单页批注最多包含 4000 个字符，请分段选择。')
        }
        if (exactRects.length > 200 || resolvedSentenceIds.length > 200 ||
            effectiveSelection.additionalPages?.some(page => page.rects.length > 200 || page.sentenceIds.length > 200)) {
          throw new Error('单页高亮超过 200 个定位框或句子，请分段选择。')
        }
        const created = await window.paperflow.createAnnotation({
          documentId: targetDocumentId,
          pageNumber: effectiveSelection.pageNumber,
          color,
          quoteText: selectionCompanion.quoteText,
          note: note?.trim() ? note.trim() : undefined,
          rects: exactRects,
          additionalPages: effectiveSelection.additionalPages,
          sentenceIds: resolvedSentenceIds
        })
        loadedAnnotationDocsRef.current.add(targetDocumentId)
        setAnnotationsByDocId(prev => {
          const next = new Map(prev)
          next.set(targetDocumentId, [...(next.get(targetDocumentId) ?? []), created])
          return next
        })
        window.getSelection()?.removeAllRanges()
        if (effectiveSelection.paneId !== primaryPaneId) {
          expectEditingSyncPaneRef.current = effectiveSelection.paneId
        }
        paneHandle?.syncPostHighlightSentence({
          pageNumber: effectiveSelection.pageNumber,
          sentenceIds: resolvedSentenceIds,
          blockKeys: resolvedBlockKeys,
          sourceRects: exactRects,
          sentenceRects: resolvedSentenceRects,
          selectedText: selectionCompanion.quoteText
        })
        setEditingAnnotation({
          paneId: effectiveSelection.paneId,
          documentId: targetDocumentId,
          annotationId: created.id
        })
      } catch (err: unknown) {
        setTranslationError(formatTranslationErrorMessage(err))
      } finally {
        setSavingAnnotation(false)
      }
    },
    [effectiveSelection, selectionCompanion, resolvePaneHandle, primaryPaneId]
  )

  const handleExplainSelection = useCallback(
    (mode: ExplainMode): void => {
      if (!selectionCompanion || !effectiveSelection) return
      const targetPaneId = effectiveSelection.paneId
      const targetDocumentId = effectiveSelection.documentId
      const requestId = explainRequestIdRef.current + 1
      explainRequestIdRef.current = requestId
      const snapshot = selectionCompanion
      const anchor = captureExplanation(effectiveSelection,
        editingAnnotation?.paneId === targetPaneId ? activeEditingAnnotation : null)
      if (snapshot.quoteText.length > 4000) {
        setExplainState({
          ...anchor, mode, loading: false, answer: null,
          error: 'AI 解读一次最多支持 4000 个字符，请缩小选区。跨页高亮和笔记可直接保存。'
        })
        return
      }

      setExplainState({
        ...anchor,
        loading: true,
        mode,
        answer: null,
        error: null
      })

      void (async () => {
        if (mode !== 'translate') {
          const handle = resolvePaneHandle(targetPaneId)
          if (handle && handle.documentId === targetDocumentId && writes.canIndex(targetDocumentId)) {
            await Promise.race([
              ragIndexer
                .ensureDocumentIndexed(handle, { priorityPages: [snapshot.pageNumber] })
                .catch(() => {}),
              new Promise<void>(resolve => window.setTimeout(resolve, 1200))
            ])
          }
        }
        if (explainRequestIdRef.current !== requestId) return
        try {
          const res = await window.paperflow.explainSelection({
            documentId: targetDocumentId,
            pageNumber: snapshot.pageNumber,
            selectedText: snapshot.quoteText,
            contextText: snapshot.contextText,
            mode
          })
          void refreshUsageAndBalance({ refreshBalance: false })
          if (explainRequestIdRef.current !== requestId) return
          setExplainState({
            ...anchor,
            loading: false,
            mode: res.mode,
            answer: res.answer,
            citations: res.citations,
            error: null
          })
        } catch (err: unknown) {
          if (explainRequestIdRef.current !== requestId) return
          setExplainState({
            ...anchor,
            loading: false,
            mode,
            answer: null,
            error: formatTranslationErrorMessage(err)
          })
        }
      })()
    },
    [selectionCompanion, effectiveSelection, editingAnnotation, activeEditingAnnotation, resolvePaneHandle, refreshUsageAndBalance, ragIndexer, writes]
  )

  const handleSaveExplainAsNote = useCallback(async (): Promise<void> => {
    if (!explainState?.answer || explainState.saved || savingAnnotation) return
    const targetDocumentId = explainState.documentId
    setSavingAnnotation(true)
    try {
      const input = buildExplanationNote(explainState, explainState.answer, resolvePaneHandle(explainState.paneId))
      const created = await window.paperflow.createAnnotation(input)
      setExplainState(current => current === explainState ? { ...current, saved: true, saveError: undefined } : current)
      loadedAnnotationDocsRef.current.add(targetDocumentId)
      setAnnotationsByDocId(prev => {
        const next = new Map(prev)
        next.set(targetDocumentId, [...(next.get(targetDocumentId) ?? []), created])
        return next
      })
    } catch (err: unknown) {
      const saveError = '保存批注失败，请重试。' + formatTranslationErrorMessage(err)
      setExplainState(current => current === explainState ? { ...current, saveError } : current)
    } finally {
      setSavingAnnotation(false)
    }
  }, [explainState, savingAnnotation, resolvePaneHandle])

  const handleUpdateAnnotation = useCallback(
    async (id: string, patch: { color?: AnnotationColor; note?: string }): Promise<void> => {
      const updated = await window.paperflow.updateAnnotation({ id, ...patch })
      setAnnotationsByDocId(prev => {
        const next = new Map(prev)
        const existing = next.get(updated.documentId)
        if (existing) {
          next.set(
            updated.documentId,
            existing.map(item => (item.id === id ? updated : item))
          )
        }
        return next
      })
    },
    []
  )

  const handleDeleteAnnotation = useCallback(
    async (id: string): Promise<void> => {
      await window.paperflow.deleteAnnotation(id)
      setAnnotationsByDocId(prev => {
        const next = new Map(prev)
        for (const [docId, list] of next.entries()) {
          if (list.some(item => item.id === id)) {
            next.set(
              docId,
              list.filter(item => item.id !== id)
            )
          }
        }
        return next
      })
      if (editingAnnotation?.annotationId === id) {
        const targetPaneId = editingAnnotation.paneId
        setEditingAnnotation(null)
        if (targetPaneId === primaryPaneId) {
          setActiveLink(null)
        } else {
          resolvePaneHandle(targetPaneId)?.clearSelection()
          setSecondarySelection(prev => (prev?.paneId === targetPaneId ? null : prev))
        }
      }
    },
    [editingAnnotation, primaryPaneId, resolvePaneHandle]
  )

  const handleExportAnnotationsMarkdown = useCallback(async () => {
    if (!activeDocumentId) return null
    return await window.paperflow.exportAnnotationsMarkdown(activeDocumentId)
  }, [activeDocumentId])

  const { ready: navigationReady, remember, jump, open: openWithHistory, travel, back, forward } = useReadingHistory({
    documents: docById, activeId: activeDocumentId,
    blocked: Boolean(activeWebTabId || settingsOpen || appSettingsSection || onboardingOpen || citationOpen),
    activeHandle: () => resolvePaneHandle(effectiveActivePaneId),
    report: library.reportError,
    open(id, position) {
      setExpandedPaneId(null)
      const pane = resolvedPanes.find(item => item.document.id === id)?.pane.id ?? effectiveActivePaneId
      handleOpenDocument(id)
      if (position) {
        if (isCompareMode) handleChangePaneViewMode(pane, position.mode)
        else persistDocViewMode(id, position.mode)
      }
    }
  })

  const handleJumpToAnnotation = useCallback(
    (annotation: AnnotationRecord): void => {
      const matchingPane =
        resolvedPanes.find(r => r.pane.id === effectiveActivePaneId && r.document.id === annotation.documentId) ??
        resolvedPanes.find(r => r.document.id === annotation.documentId)
      const targetPaneId = matchingPane?.pane.id ?? primaryPaneId
      const handle = resolvePaneHandle(targetPaneId)
      if (!handle) return
      setActivePaneId(targetPaneId)
      remember()
      handle.navigateToPage(annotation.pageNumber)
      if (annotation.rects.length > 0) {
        handle.highlightAnnotation(annotation)
      }
    },
    [resolvedPanes, effectiveActivePaneId, primaryPaneId, resolvePaneHandle, setActivePaneId, remember]
  )

  const handleSaveAiReplyAsNote = useCallback(
    async (input: { quoteText: string; note: string; pageNumber?: number }): Promise<boolean> => {
      const targetDocId = activeDocumentIdRef.current
      if (!targetDocId) return false
      const fallbackPage = resolvePaneHandle(effectiveActivePaneId)?.getPageNumber() ?? mirrorState.currentPage ?? 1
      const pageNumber = Math.max(1, input.pageNumber ?? fallbackPage)
      try {
        const created = await window.paperflow.createAnnotation({
          documentId: targetDocId,
          pageNumber,
          color: 'blue',
          quoteText: input.quoteText.trim().slice(0, 4000) || '[AI 笔记]',
          note: input.note.trim().slice(0, 8000),
          rects: [],
          sentenceIds: []
        })
        loadedAnnotationDocsRef.current.add(targetDocId)
        setAnnotationsByDocId(prev => {
          const next = new Map(prev)
          next.set(targetDocId, [...(next.get(targetDocId) ?? []), created])
          return next
        })
        return true
      } catch (err: unknown) {
        library.reportError(err instanceof Error ? err.message : '保存 AI 对话为批注失败。')
        return false
      }
    },
    [effectiveActivePaneId, mirrorState.currentPage, resolvePaneHandle, library, activeDocumentIdRef]
  )

  const { referenceTargets, handlePeekReference, handleJumpToPage, handleReturnToPage } = useReferencePeek({
    state: referencePeek, quoteText: selectionCompanion?.quoteText,
    paneId: effectiveSelection?.paneId ?? effectiveActivePaneId,
    resolvePaneHandle, pdfScrollEl, translationScrollEl
  })

  // 点击目录标题：跳转目标页并同步在原文 / 双栏 / 译文中高亮定位该章节标题
  const handleOutlineNavigate = useCallback(
    (item: PdfOutlineItem): void => {
      const targetPage = item.pageNumber
      const targetDocId = selectedDocumentIdRef.current
      if (!targetPage || !targetDocId) return
      const reqId = ++outlineRequestIdRef.current

      const pickMatchedBlock = (layout: PageLayoutResult) => {
        let bestBlock: PageLayoutResult['blocks'][number] | null = null
        let bestScore = 0
        for (const block of layout.blocks) {
          const score = scoreOutlineHeadingMatch(getBlockPlainText(block), block.kind, item.title)
          if (score > bestScore) {
            bestScore = score
            bestBlock = block
          }
        }
        return bestScore >= 68 ? bestBlock : null
      }

      const scrollHighlightIntoView = (pageNum: number, attempt = 0): void => {
        if (outlineRequestIdRef.current !== reqId || selectedDocumentIdRef.current !== targetDocId) return
        const leftHighlight = pdfScrollEl?.querySelector<HTMLElement>(
          `.pdf-page[data-page-number="${pageNum}"] .pdf-sentence-highlight`
        )
        const rightHighlight =
          translationScrollEl?.querySelector<HTMLElement>(
            `.translation-page[data-page-number="${pageNum}"] .translation-overlay-sentence.is-active`
          ) ??
          translationScrollEl?.querySelector<HTMLElement>(
            `.translation-page[data-page-number="${pageNum}"] .translation-mirror-sentence.is-active`
          )
        if (leftHighlight && pdfScrollEl) {
          const pageEl = pdfScrollEl.querySelector<HTMLElement>(`.pdf-page[data-page-number="${pageNum}"]`)
          const rootBox = pdfScrollEl.getBoundingClientRect()
          const hlBox = leftHighlight.getBoundingClientRect()
          const pageTopScroll = pageEl
            ? pdfScrollEl.scrollTop + (pageEl.getBoundingClientRect().top - rootBox.top - pdfScrollEl.clientTop)
            : 0
          const offsetFromTop = Math.min(96, pdfScrollEl.clientHeight * 0.16)
          const desired = pdfScrollEl.scrollTop + (hlBox.top - rootBox.top - pdfScrollEl.clientTop) - offsetFromTop
          const clamped = Math.max(
            pageTopScroll,
            Math.min(Math.max(0, pdfScrollEl.scrollHeight - pdfScrollEl.clientHeight), desired)
          )
          if (Math.abs(pdfScrollEl.scrollTop - clamped) > 4) {
            cancelNavigationRef.current?.()
            pdfScrollEl.scrollTop = clamped
          }
        }
        if (rightHighlight && translationScrollEl && (effectivePrimaryViewMode === 'translation' || !scrollSyncLocked)) {
          const pageEl = translationScrollEl.querySelector<HTMLElement>(`.translation-page[data-page-number="${pageNum}"]`)
          const rootBox = translationScrollEl.getBoundingClientRect()
          const hlBox = rightHighlight.getBoundingClientRect()
          const pageTopScroll = pageEl
            ? translationScrollEl.scrollTop + (pageEl.getBoundingClientRect().top - rootBox.top - translationScrollEl.clientTop)
            : 0
          const offsetFromTop = Math.min(96, translationScrollEl.clientHeight * 0.16)
          const desired =
            translationScrollEl.scrollTop + (hlBox.top - rootBox.top - translationScrollEl.clientTop) - offsetFromTop
          const clamped = Math.max(
            pageTopScroll,
            Math.min(Math.max(0, translationScrollEl.scrollHeight - translationScrollEl.clientHeight), desired)
          )
          if (Math.abs(translationScrollEl.scrollTop - clamped) > 4) {
            translationScrollEl.scrollTop = clamped
          }
        }
        if (!leftHighlight && !rightHighlight && attempt < 12) {
          window.setTimeout(() => scrollHighlightIntoView(pageNum, attempt + 1), 80)
        }
      }

      void (async () => {
        let layout = layoutsRef.current.get(targetPage) ?? null
        if (!layout && analyzePageRef.current) {
          layout = await analyzePageRef.current(targetPage).catch(() => null)
          if (layout && selectedDocumentIdRef.current === targetDocId) {
            handlePageLayout(targetPage, layout)
          }
        }
        if (!layout || selectedDocumentIdRef.current !== targetDocId || outlineRequestIdRef.current !== reqId) return
        const block = pickMatchedBlock(layout)
        if (!block) return
        const sentenceIds = block.sentences.map(s => s.id)
        const blockRects = block.sentences.flatMap(s => s.rects)
        const nextSentenceRects = blockRects.length > 0 ? blockRects : [block.bounds]
        setActiveLink({
          pageNumber: targetPage,
          sentenceIds,
          blockKeys: [computeStableTranslationBlockKey(block)],
          sourceRects: nextSentenceRects,
          sentenceRects: nextSentenceRects,
          origin: 'right',
          suppressLeftOverlay: false
        })
        window.requestAnimationFrame(() => scrollHighlightIntoView(targetPage, 0))
      })()
    },
    [handlePageLayout, pdfScrollEl, translationScrollEl, effectivePrimaryViewMode, scrollSyncLocked]
  )

  const handleJumpToSearchHit = useCallback(
    (hit: LibrarySearchHit): void => {
      if (!docByIdRef.current.has(hit.documentId)) return
      setExpandedPaneId(null)
      remember()
      handleOpenDocument(hit.documentId)
      const pane = resolvedPanes.find(item => item.document.id === hit.documentId)?.pane ?? activePaneItem?.pane
      const mode = isCompareMode && pane ? getPaneViewMode(pane) : resolveDocumentViewMode(docViewModes, hit.documentId)
      if ((hit.source === 'translation' && mode === 'source') ||
          ((hit.source === 'annotation' || hit.source === 'original') && mode === 'translation')) {
        if (isCompareMode && pane) handleChangePaneViewMode(pane.id, 'dual')
        else persistDocViewMode(hit.documentId, 'dual')
      }
      setPendingHit(hit)
    },
    [remember, handleOpenDocument, resolvedPanes, activePaneItem, isCompareMode, docViewModes, handleChangePaneViewMode, persistDocViewMode, setExpandedPaneId]
  )

  const handleActivePage = useCallback((documentId: string, page: number): void | (() => void) => {
    if (activeWebTabId || activeDocumentId !== documentId) return
    readingPageRef.current = { documentId, page }
    if (!docByIdRef.current.get(documentId)?.isTemporary) updateLocalProgress(documentId, page)
    if (!pendingHit?.pageNumber || pendingHit.documentId !== documentId) return navigationReady(documentId)
    if (pendingHit.annotationId && !annotationsByDocId.has(documentId)) return
    const target = pendingHit.pageNumber
    // 等待新栏注册导航句柄、译文区根据新页数完成布局。切换标签时撤销旧请求。
    const frame = requestAnimationFrame(() => {
      const handle = resolvePaneHandle(effectiveActivePaneId)
      if (handle?.documentId !== documentId) return
      handle.navigateToPage(target)
      if (pendingHit.source === 'original' && pendingHit.query) {
        const toolbar = effectiveActivePaneId === primaryPaneId
          ? toolbarActionsRef.current
          : paneToolbarRefs.current.get(effectiveActivePaneId)?.current
        toolbar?.findOnPage(pendingHit.query, target)
      }
      if (pendingHit.source === 'translation' && handle.getViewMode() === 'dual' && !handle.getScrollSyncLocked()) {
        const { translation } = handle.getScrollElements()
        translation?.querySelector<HTMLElement>(`.translation-page[data-page-number="${target}"]`)
          ?.scrollIntoView({ block: 'start' })
      }
      const annotation = annotationsByDocId.get(documentId)?.find(item => item.id === pendingHit.annotationId)
      if (annotation?.rects.length) handle.highlightAnnotation(annotation)
      setPendingHit(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [activeWebTabId, activeDocumentId, updateLocalProgress, navigationReady, pendingHit, resolvePaneHandle, effectiveActivePaneId, primaryPaneId, annotationsByDocId])

  const searchRevision = useMemo(
    () => ({ documents: library.documents, annotationsByDocId, translationsByPage, translationRevision }),
    [library.documents, annotationsByDocId, translationsByPage, translationRevision]
  )

  const handleRightDrivingLeft = useCallback((): void => {
    cancelNavigationRef.current?.()
  }, [])

  const scrollSyncLockedRef = useRef(scrollSyncLocked)
  scrollSyncLockedRef.current = scrollSyncLocked

  const { syncRightToLeft, suppressSync } = useDualScrollSync({
    leftEl: pdfScrollEl,
    rightEl: effectivePrimaryViewMode === 'dual' ? translationScrollEl : null,
    locked: scrollSyncLocked && effectivePrimaryViewMode === 'dual',
    onRightDrivingLeft: handleRightDrivingLeft
  })
  suppressSyncRef.current = suppressSync

  useLayoutEffect(() => {
    cancelActiveContainerAnimations(pdfScrollEl, translationScrollEl)
  }, [effectivePrimaryViewMode, pdfScrollEl, translationScrollEl])

  useEffect(() => {
    const token = activeLink?.focusToken
    if (!activeLink || activeLink.committed === false || activeLink.interaction === 'programmatic' || token === undefined) return
    if (lastCenteredTokenRef.current === token) return
    lastCenteredTokenRef.current = token
    return scheduleFocusAndCenterActiveSentence({
      activeLink,
      viewMode: effectivePrimaryViewModeRef.current,
      scrollSyncLocked: scrollSyncLockedRef.current,
      pdfScrollEl,
      translationScrollEl,
      layouts: layoutsRef.current,
      getScale: () => mirrorStateRef.current.scale,
      setScale: (next, opts) => toolbarActionsRef.current?.setScale(next, opts),
      onBeforeLeftScroll: () => cancelNavigationRef.current?.(),
      onSuppressDualSync: suppressSync
    })
  }, [activeLink, pdfScrollEl, translationScrollEl, suppressSync, effectivePrimaryViewMode])

  const pageSizeCount = Object.keys(mirrorState.pageSizes).length
  const pageInsetCount = Object.keys(mirrorState.pageInsets).length

  useLayoutEffect(() => {
    if (
      !scrollSyncLocked ||
      effectivePrimaryViewMode !== 'dual' ||
      !pdfScrollEl ||
      !translationScrollEl ||
      mirrorState.pageCount <= 0
    ) {
      return
    }
    syncRightToLeft(true)
  }, [
    scrollSyncLocked,
    effectivePrimaryViewMode,
    isCompareMode,
    pdfScrollEl,
    translationScrollEl,
    mirrorState.pageCount,
    mirrorState.scale,
    mirrorState.cropMargins,
    mirrorState.headerOffsetPx,
    pageSizeCount,
    pageInsetCount,
    dualSplitRatio,
    libraryCollapsed,
    syncRightToLeft
  ])

  const getSplitDragContext = useCallback((): { leftWidth: number; rightWidth: number } | null => {
    const reader = readerPanelRef.current
    const workspace = workspaceRef.current
    if (!reader || !workspace) return null
    const rightEl = workspace.querySelector<HTMLElement>('.translation-panel')
    if (!rightEl) return null
    return {
      leftWidth: reader.getBoundingClientRect().width,
      rightWidth: rightEl.getBoundingClientRect().width
    }
  }, [])

  const targetImportFolderId = useMemo(() => {
    if (!activeFolderId || activeFolderId === 'unassigned') return null
    return library.folders.some(f => f.id === activeFolderId) ? activeFolderId : null
  }, [activeFolderId, library.folders])

  const importPdf = useCallback((): void => {
    // 与系统选框、文件校验并行读取本地组件，取消导入也不创建 Worker 或读取正文。
    void import('./features/reader/PdfViewer').catch(() => {})
    void library.importPdf(targetImportFolderId)
  }, [library, targetImportFolderId])
  const retryLibrary = (): void => { void library.refresh() }

  const {
    webPdfModal, setWebPdfModal, recentlyImportedDocId, libraryNoticeAction, clearImportNotice,
    resetWebImports, handleCloseWebTab, handleVerifyPendingImport, handleRemovePendingImport,
    handleRetryPendingImport, openWebPdfWithAutoFallback
  } = useWebImports({
    tabs, library, handleOpenDocument, targetImportFolderId, isEditableTarget,
    pasteBlocked: Boolean(onboardingOpen || settingsOpen || appSettingsSection || citationOpen)
  })

  const handlePromoteTemporaryDocument = useCallback(
    async (documentId: string, folderId?: string | null): Promise<void> => {
      const targetFolder = folderId !== undefined ? folderId : targetImportFolderId
      const promoted = await library.promoteTemporaryDocument({
        documentId,
        ...(targetFolder !== undefined ? { folderId: targetFolder } : {})
      })
      if (promoted) {
        await refreshDocumentScope(promoted.id)
      }
    },
    [library, targetImportFolderId, refreshDocumentScope]
  )

  const handleDiscardTemporaryDocument = useCallback(
    async (documentId: string): Promise<void> => {
      translationActions.cancel(documentId)
      if (openTabIds.includes(documentId) || resolvedPanes.some(p => p.document.id === documentId)) {
        handleCloseTab(documentId)
      }
      await library.deleteDocument(documentId, true)
    },
    [handleCloseTab, library, openTabIds, resolvedPanes, translationActions]
  )

  const handleClearTemporaryDocuments = useCallback(async (): Promise<number> => {
    const tempIds = library.temporaryDocuments.map(doc => doc.id)
    for (const tempId of tempIds) {
      translationActions.cancel(tempId)
    }
    const tempIdSet = new Set(tempIds)
    const remainingTabs = openTabIds.filter(id => !tempIdSet.has(id))
    const remainingPanes = resolvedPanes.map(r => r.pane).filter(p => !tempIdSet.has(p.documentId))
    if (remainingTabs.length !== openTabIds.length) {
      setOpenTabIds(remainingTabs)
    }
    if (remainingPanes.length !== resolvedPanes.length) {
      if (remainingPanes.length > 0) {
        setSplitPanes(remainingPanes)
      } else if (library.documents[0]) {
        const fbId = library.documents[0].id
        setOpenTabIds(prev => (prev.includes(fbId) ? prev : [...prev, fbId]))
        setSplitPanes([{ id: PRIMARY_PANE_ID, documentId: fbId, weight: 1 }])
      } else {
        setSplitPanes([])
      }
    }
    return library.clearTemporaryDocuments()
  }, [library, openTabIds, resolvedPanes, setOpenTabIds, setSplitPanes, translationActions])

  const handleAutoDetectTitle = useCallback(
    async (doc: DocumentRecord): Promise<void> => {
      try {
        const bytes = await window.paperflow.readPdfBytes(doc.id)
        const detected = await extractTitleFromPdfBytes(bytes, doc.displayTitle)
        if (!detected) {
          library.reportNotice('未能从首页提取到更清晰的论文标题，可点击重命名手动修改。')
          return
        }
        const ok = await library.renameDocument(doc.id, detected)
        if (ok) {
          library.reportNotice(`已识别论文标题：「${detected}」`)
        }
      } catch {
        library.reportError('识别论文标题失败，请重试。')
      }
    },
    [library]
  )

  const handleBatchMoveToFolder = useCallback(
    async (documentIds: string[], folderId: string | null): Promise<void> => {
      let moved = 0
      for (const documentId of documentIds) {
        const ok = await library.updateDocumentMeta({ documentId, folderId })
        if (ok) moved += 1
      }
      if (selectedDocumentIdRef.current && documentIds.includes(selectedDocumentIdRef.current)) {
        await refreshDocumentScope(selectedDocumentIdRef.current)
      }
      if (moved > 0) {
        const folderName = folderId
          ? library.folders.find(f => f.id === folderId)?.name ?? '目标分类'
          : '未分类'
        library.reportNotice(`已将 ${moved} 篇文献移动到「${folderName}」`)
      }
    },
    [library, refreshDocumentScope]
  )

  const handleBatchAddTag = useCallback(
    async (documentIds: string[], rawTag: string): Promise<void> => {
      const cleanTag = rawTag.trim()
      if (!cleanTag) return
      let updated = 0
      for (const documentId of documentIds) {
        const doc = library.documents.find(d => d.id === documentId)
        if (!doc) continue
        const existing = doc.tags ?? []
        if (existing.some(t => t.toLowerCase() === cleanTag.toLowerCase())) continue
        const ok = await library.updateDocumentMeta({ documentId, tags: [...existing, cleanTag] })
        if (ok) updated += 1
      }
      if (updated > 0) {
        library.reportNotice(`已为 ${updated} 篇文献添加标签 #${cleanTag}`)
      }
    },
    [library]
  )

  const handleAddGlossaryTerm = useCallback(
    async (input: { source: string; target: string; retranslateAfter?: boolean }): Promise<boolean> => {
      const targetDocId = effectiveSelection?.documentId ?? activeDocumentIdRef.current
      if (!targetDocId) return false
      const source = input.source.trim()
      const target = input.target.trim()
      if (!source || !target) return false

      const targetFolderId = documentScope?.folderId ?? null
      center.scheduler.pauseAll()
      if (targetFolderId) {
        const folder = library.folders.find(f => f.id === targetFolderId)
        if (!folder) return false
        const nextGlossary = [
          ...folder.glossary.filter(item => item.source.trim().toLowerCase() !== source.toLowerCase()),
          { source, target }
        ]
        const savedFolder = await library.updateFolder({
          id: folder.id,
          glossary: nextGlossary
        })
        if (!savedFolder) return false
      } else {
        const current = await window.paperflow.getTranslationSettings()
        const nextGlossary = [
          ...current.glossary.filter(item => item.source.trim().toLowerCase() !== source.toLowerCase()),
          { source, target }
        ]
        const savedSettings = await window.paperflow.saveTranslationSettings({
          provider: current.provider,
          targetLanguage: current.targetLanguage,
          glossary: nextGlossary,
          openai: {
            baseUrl: current.openai.baseUrl,
            model: current.openai.model
          },
          cli: current.cli
        })
        invalidateTranslationSession()
        setTranslationSettings(savedSettings)
      }

      await refreshDocumentScope(targetDocId)

      if (input.retranslateAfter && effectiveSelection && effectiveSelection.blockKeys.length > 0) {
        const handle = resolvePaneHandle(effectiveSelection.paneId)
        for (const blockKey of effectiveSelection.blockKeys) {
          if (handle) {
            void handle.retranslateBlock(effectiveSelection.pageNumber, blockKey)
          }
        }
      }
      return true
    },
    [documentScope?.folderId, library, refreshDocumentScope, effectiveSelection, resolvePaneHandle, activeDocumentIdRef, invalidateTranslationSession, center.scheduler]
  )

  const handleExportBackup = useCallback(async (includeResearch: boolean): Promise<void> => {
    if (backingUp) return
    setBackingUp(true)
    try {
      const result = await window.paperflow.exportBackup(includeResearch)
      if (!result.canceled) {
        library.reportNotice(
          `已导出备份 ${result.fileName ?? '.zip'}：${result.documentCount} 篇文献、${result.annotationCount} 条批注、${result.glossaryCount} 条术语${includeResearch ? '、' + result.researchCount + ' 个科研主题' : ''}（含 Zotero/EndNote/Obsidian 兼容文件）`
        )
      }
    } catch (err: unknown) {
      library.reportError(err instanceof Error ? err.message : '导出备份失败，请重试。')
    } finally {
      setBackingUp(false)
    }
  }, [backingUp, library])

  const handleExportFolderPdfs = useCallback(
    async (input: ExportFolderPdfsInput): Promise<void> => {
      if (backingUp) return
      setBackingUp(true)
      try {
        const result = await window.paperflow.exportFolderPdfs(input)
        if (!result.canceled) {
          const notesPart =
            result.exportedNotesCount > 0 ? `、${result.exportedNotesCount} 份批注 (.md)` : ''
          library.reportNotice(
            `已按分类目录导出 ${result.exportedCount} 篇 PDF${notesPart}（${result.folderCount} 个文件夹）至：${result.targetDir ?? ''}`
          )
        }
      } catch (err: unknown) {
        library.reportError(err instanceof Error ? err.message : '导出分类 PDF 失败，请重试。')
      } finally {
        setBackingUp(false)
      }
    },
    [backingUp, library]
  )

  const handleExportFolderBibtex = useCallback(
    async (input: { scope: 'all' | 'unassigned' | 'folder'; folderId?: string }): Promise<void> => {
      if (backingUp) return
      setBackingUp(true)
      try {
        const citationsByDocId: Record<
          string,
          {
            title?: string
            authors?: string[]
            year?: string
            venue?: string
            doi?: string
            citeKey?: string
          }
        > = {}
        for (const doc of library.documents) {
          try {
            const raw = localStorage.getItem(`paperflow:citation:v2:${doc.id}`)
            if (!raw) continue
            const parsed = JSON.parse(raw) as Partial<{
              title: string
              authors: string[]
              year: string
              venue: string
              doi: string
              citeKey: string
            }>
            citationsByDocId[doc.id] = {
              ...(typeof parsed.title === 'string' && parsed.title.trim() ? { title: parsed.title.trim() } : {}),
              ...(Array.isArray(parsed.authors)
                ? { authors: parsed.authors.filter((a): a is string => typeof a === 'string' && Boolean(a.trim())) }
                : {}),
              ...(typeof parsed.year === 'string' && parsed.year.trim() ? { year: parsed.year.trim() } : {}),
              ...(typeof parsed.venue === 'string' && parsed.venue.trim() ? { venue: parsed.venue.trim() } : {}),
              ...(typeof parsed.doi === 'string' && parsed.doi.trim() ? { doi: parsed.doi.trim() } : {}),
              ...(typeof parsed.citeKey === 'string' && parsed.citeKey.trim() ? { citeKey: parsed.citeKey.trim() } : {})
            }
          } catch {
            // 忽略单篇坏缓存，回退默认文献标题
          }
        }
        const result = await window.paperflow.exportFolderBibtex({
          ...input,
          citationsByDocId
        })
        if (result.count === 0) {
          library.reportNotice('当前所选分类下暂无文献，未生成 .bib 文件。')
        } else if (!result.canceled && result.fileName) {
          library.reportNotice(`已批量导出 ${result.count} 条引用至 ${result.fileName}`)
        }
      } catch (err: unknown) {
        library.reportError(err instanceof Error ? err.message : '批量导出 .bib 失败，请重试。')
      } finally {
        setBackingUp(false)
      }
    },
    [backingUp, library]
  )

  const handleImportBackup = useCallback(async (): Promise<void> => {
    if (backingUp) return
    setBackingUp(true)
    try {
      const result = await window.paperflow.importBackup()
      if (!result.canceled) {
        await library.refresh()
        const settings = await window.paperflow.getTranslationSettings().catch(() => null)
        if (settings) setTranslationSettings(settings)
        const restoredProfile = await window.paperflow.getResearchProfile().catch(() => null)
        if (restoredProfile) setResearchProfile(restoredProfile)
        loadedAnnotationDocsRef.current.clear()
        const nextAnnMap = new Map<string, AnnotationRecord[]>()
        for (const docId of openAnnotationDocIds) {
          loadedAnnotationDocsRef.current.add(docId)
          const items = await window.paperflow.listAnnotations(docId).catch(() => null)
          if (items) nextAnnMap.set(docId, items)
        }
        setAnnotationsByDocId(nextAnnMap)
        queriedCachePagesRef.current.clear()
        setTranslationRevision(r => r + 1)
        library.reportNotice(
          `已恢复 ${result.fileName ?? '备份'}：新增 ${result.importedDocuments} 篇、已有 ${result.existingDocuments} 篇、批注 ${result.restoredAnnotations} 条、译文 ${result.restoredTranslations} 块、术语 ${result.restoredGlossary} 条` +
          (result.restoredResearch || result.existingResearch
            ? `。科研主题新增 ${result.restoredResearch} 个，保留本地已有主题 ${result.existingResearch} 个。` : '')
        )
      }
    } catch (err: unknown) {
      library.reportError(err instanceof Error ? err.message : '恢复备份失败，请确认压缩包有效。')
    } finally {
      setBackingUp(false)
    }
  }, [backingUp, library, openAnnotationDocIds])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (onboardingOpen || event.defaultPrevented) return
      if (event.key === 'Escape') {
        if (appSettingsSection) {
          setAppSettingsSection(null)
        } else if (citationOpen) {
          setCitationOpen(false)
        } else if (!settingsOpen) {
          if (peekState) {
            dismissPeek()
          } else if (explainState) {
            explainRequestIdRef.current += 1
            setExplainState(null)
          } else if (immersive && !editingAnnotation && !selectionCompanion && !webPdfModal.open && !editingFolderId &&
              !isEditableTarget(event.target)) {
            setImmersiveDocument(null)
          } else {
            setActiveLink(null)
            setEditingAnnotation(null)
            setSecondarySelection(null)
            clearOtherSecondarySelections()
            window.getSelection()?.removeAllRanges()
          }
        }
        return
      }

      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return
      if (settingsOpen) return

      if (matchesShortcutEvent(event, shortcuts.commands)) {
        if (activeWebTabId || webPdfModal.open || editingFolderId || appSettingsSection || citationOpen || document.querySelector('dialog[open]')) return
        event.preventDefault()
        setTool('commands')
        return
      }
      if (matchesShortcutEvent(event, shortcuts.toggleShortcuts)) {
        event.preventDefault()
        setCitationOpen(false)
        setAppSettingsSection(section => section === 'shortcuts' ? null : 'shortcuts')
        return
      }

      if (appSettingsSection || citationOpen) return

      if (matchesShortcutEvent(event, shortcuts.toggleImmersive)) {
        if (!event.repeat && selectedDocumentId && !activeWebTabId && !webPdfModal.open && !editingFolderId &&
            !aiDockMetrics.hasModalOverlay) {
          event.preventDefault()
          setThemeMenuOpen(false)
          setBatchOptionsOpen(false)
          setTranslationExportOpen(false)
          setImmersiveDocument(immersive ? null : selectedDocumentId)
        }
        return
      }

      if (matchesShortcutEvent(event, shortcuts.toggleTheme)) {
        event.preventDefault()
        setTheme(curr => (curr === 'light' ? 'sepia' : curr === 'sepia' ? 'dark' : 'light'))
        return
      }
      if (matchesShortcutEvent(event, shortcuts.toggleLibrary)) {
        event.preventDefault()
        setImmersiveDocument(null)
        setLibraryCollapsed(immersive ? false : !libraryCollapsed)
        return
      }
      if (matchesShortcutEvent(event, shortcuts.toggleAiChat)) {
        event.preventDefault()
        setImmersiveDocument(null)
        setAiChatOpen(immersive ? true : !aiChatOpen)
        setAiChatDrawerExpanded(true)
        return
      }
      if (!selectedDocumentId) return
      if (matchesShortcutEvent(event, shortcuts.cycleViewMode)) {
        event.preventDefault()
        if (isCompareMode) {
          setSplitPanes(prev =>
            prev.map(p => {
              if (p.id !== effectiveActivePaneId) return p
              const curr = getPaneViewMode(p)
              const next: SplitPaneViewMode = curr === 'dual' ? 'translation' : curr === 'translation' ? 'source' : 'dual'
              return { ...p, viewMode: next }
            })
          )
        } else {
          setViewMode(curr => (curr === 'dual' ? 'translation' : curr === 'translation' ? 'source' : 'dual'), true)
        }
      } else if (matchesShortcutEvent(event, shortcuts.toggleOutline)) {
        event.preventDefault()
        if (isCompareMode) {
          const activeIdx = resolvedPanes.findIndex(item => item.pane.id === effectiveActivePaneId)
          const targetIdx = activeIdx >= 0 ? activeIdx : 0
          const targetPane = resolvedPanes[targetIdx]
          if (targetPane) {
            if (getPaneViewMode(targetPane.pane) === 'translation') {
              handleChangePaneViewMode(targetPane.pane.id, 'dual')
            }
            if (targetIdx === 0) {
              toolbarActionsRef.current?.toggleOutline()
            } else {
              getPaneToolbarRef(targetPane.pane.id).current?.toggleOutline()
            }
          }
        } else {
          if (viewMode === 'translation') {
            setViewMode('dual')
          }
          toolbarActionsRef.current?.toggleOutline()
        }
      } else if (matchesShortcutEvent(event, shortcuts.toggleAnnotations)) {
        event.preventDefault()
        setImmersiveDocument(null)
        setAnnotationsOpen(immersive ? true : !annotationsOpen)
      } else if (matchesShortcutEvent(event, shortcuts.openCitation)) {
        event.preventDefault()
        setCitationOpen(true)
      } else if (matchesShortcutEvent(event, shortcuts.quickHighlight) && selectionCompanion && !savingAnnotation && !editingAnnotation) {
        event.preventDefault()
        void handleCreateHighlight('yellow')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    onboardingOpen,
    settingsOpen,
    immersive, activeWebTabId, webPdfModal.open, editingFolderId, aiDockMetrics.hasModalOverlay,
    libraryCollapsed, aiChatOpen, annotationsOpen,
    appSettingsSection,
    citationOpen,
    shortcuts,
    peekState,
    dismissPeek,
    explainState,
    selectedDocumentId,
    isCompareMode,
    effectiveActivePaneId,
    resolvedPanes,
    viewMode,
    setViewMode,
    handleChangePaneViewMode,
    getPaneToolbarRef,
    selectionCompanion,
    savingAnnotation,
    editingAnnotation,
    handleCreateHighlight,
    clearOtherSecondarySelections,
    setSplitPanes
  ])

  useEffect(() => {
    const resetDrop = (): void => {
      dragDepthRef.current = 0
      setDropKind(null)
      setDragHover(null)
      setActiveWorkspaceDrag(null)
    }
    window.addEventListener('blur', resetDrop)
    window.addEventListener('dragend', resetDrop)
    return () => {
      window.removeEventListener('blur', resetDrop)
      window.removeEventListener('dragend', resetDrop)
    }
  }, [setDragHover])

  const onShellDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (hasDraggedFiles(event.dataTransfer) || hasDraggedWebUrl(event.dataTransfer)) event.preventDefault()
  }

  const onShellDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (hasDraggedFiles(event.dataTransfer) || hasDraggedWebUrl(event.dataTransfer)) event.preventDefault()
  }

  const onWorkspaceDragEnter = (event: DragEvent<HTMLElement>): void => {
    const isFiles = hasDraggedFiles(event.dataTransfer)
    const isUrl = !isFiles && hasDraggedWebUrl(event.dataTransfer)
    if (!isFiles && !isUrl) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDropKind(isFiles ? 'files' : 'url')
  }

  const onWorkspaceDragOver = (event: DragEvent<HTMLElement>): void => {
    const isFiles = hasDraggedFiles(event.dataTransfer)
    const isUrl = !isFiles && hasDraggedWebUrl(event.dataTransfer)
    if (!isFiles && !isUrl) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropKind(isFiles ? 'files' : 'url')
  }

  const onWorkspaceDragLeave = (event: DragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(event.dataTransfer) && !hasDraggedWebUrl(event.dataTransfer)) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDropKind(null)
  }

  const onWorkspaceDrop = (event: DragEvent<HTMLElement>): void => {
    const isFiles = hasDraggedFiles(event.dataTransfer)
    const droppedUrl = !isFiles ? extractDroppedWebUrl(event.dataTransfer) : null
    if (!isFiles && !droppedUrl) {
      if (hasDraggedWebUrl(event.dataTransfer)) {
        event.preventDefault()
        dragDepthRef.current = 0
        setDropKind(null)
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setDropKind(null)
    if (isFiles) {
      const files = event.dataTransfer.files
      if (files.length > 0 && !library.importing) {
        void library.importDroppedFiles(files, targetImportFolderId)
      }
      return
    }
    if (droppedUrl) {
      void openWebPdfWithAutoFallback({
        url: droppedUrl,
        temporary: true
      })
    }
  }

  const hasDocument = Boolean(library.selected)
  const shownTitle = useMemo(() => {
    const doc = library.selected
    if (!doc) return ''
    const defaultTitle = doc.originalFilename.replace(/\.pdf$/i, '') || doc.originalFilename
    return doc.displayTitle !== defaultTitle ? doc.displayTitle : doc.originalFilename
  }, [library.selected])

  const engineLabel = useMemo(() => {
    if (!translationSettings) return undefined
    if (translationSettings.provider === 'openai-compatible') {
      return translationSettings.openai.model || undefined
    }
    if (translationSettings.cli.preset === 'codex') return 'Codex CLI'
    if (translationSettings.cli.preset === 'gemini') return 'Gemini CLI'
    return translationSettings.cli.command || '自定义 CLI'
  }, [translationSettings])

  const currentLayout = layouts.get(mirrorState.currentPage)
  const currentCache = translationsByPage.get(mirrorState.currentPage)
  const currentProgress = countTranslatedBlocks(currentLayout, currentCache)
  const isCurrentTranslating = translatingPage === mirrorState.currentPage
  const isCurrentNoText =
    mirrorState.pageTextStatus[mirrorState.currentPage] === false ||
    (currentLayout !== undefined && !currentLayout.hasText)
  const isCurrentFullyTranslated =
    currentProgress.total > 0 && currentProgress.translated === currentProgress.total

  let summaryText = ''
  if (hasDocument) {
    if (batchQueue) {
      summaryText = `连续翻译第 ${batchQueue.currentPage} 页 · 已完成 ${batchQueue.completedPages}/${batchQueue.totalPages} 页…`
    } else if (isCurrentNoText) {
      summaryText = `第 ${mirrorState.currentPage} 页 · 扫描页`
    } else if (!currentLayout) {
      summaryText = `第 ${mirrorState.currentPage} 页 · 待解析`
    } else if (isCurrentTranslating) {
      summaryText = `第 ${mirrorState.currentPage} 页 · 正在翻译 (${currentProgress.translated}/${currentProgress.total})…`
    } else if (isCurrentFullyTranslated || currentProgress.translated > 0) {
      summaryText = `第 ${mirrorState.currentPage} 页 · 已译 ${currentProgress.translated}/${currentProgress.total}`
    } else {
      const colLabel = currentLayout.columnCount >= 2 ? `${currentLayout.columnCount} 栏` : '单栏'
      summaryText = `第 ${mirrorState.currentPage} 页 · ${colLabel} · ${currentProgress.total} 块待译`
    }
  }
  const fullSummary = engineLabel ? `${summaryText} · ${engineLabel}` : summaryText

  const researchBadgeLabel = useMemo(() => formatResearchProfileBadge(researchProfile), [researchProfile])
  const headerEnginePill = useMemo(
    () => formatHeaderEnginePill(translationSettings, engineLabel ?? null, providerBalance, usageSummary),
    [translationSettings, engineLabel, providerBalance, usageSummary]
  )

  const staleScopeNotice = useMemo(() => {
    if (!documentScope) return null
    const pageCache = translationsByPage.get(mirrorState.currentPage)
    if (!pageCache || pageCache.size === 0) return null
    const expectedSuffix = `|scope:${documentScope.scopeFingerprint}`
    let staleCount = 0
    for (const row of pageCache.values()) {
      if (
        row.translatedText.trim() &&
        row.providerSignature.includes('|scope:') &&
        !row.providerSignature.endsWith(expectedSuffix)
      ) {
        staleCount += 1
      }
    }
    if (staleCount === 0) return null
    return `当前页有 ${staleCount} 段译文基于旧词库/旧分类缓存`
  }, [documentScope, translationsByPage, mirrorState.currentPage])

  const editingFolder = useMemo(
    () => (editingFolderId ? library.folders.find(f => f.id === editingFolderId) ?? null : null),
    [editingFolderId, library.folders]
  )

  const openPaneLabels = useMemo((): Record<string, string> => {
    const map: Record<string, string> = {}
    if (resolvedPanes.length <= 1) return map
    resolvedPanes.forEach((item, index) => {
      const badge = formatPaneBadgeShort(index, resolvedPanes.length)
      map[item.document.id] = map[item.document.id] ? `${map[item.document.id]}/${badge}` : badge
    })
    return map
  }, [resolvedPanes])

  const viewedLibraryDocuments = useMemo(() => {
    if (resolvedPanes.length === 0) return []
    if (resolvedPanes.length === 1) return [{ document: resolvedPanes[0].document }]
    return resolvedPanes.map((item, index) => ({
      document: item.document,
      paneLabel: formatPaneSlotLabel(index, resolvedPanes.length)
    }))
  }, [resolvedPanes])

  const { collectChatContexts, collectSkillContexts } = useStudyContexts({
    resolvedPanes, effectiveActivePaneId, mirrorState, paneStudyHandlesRef, extractPageTextRef, annotationsByDocId
  })

  const handlePrepareRagIndex = useCallback(
    async (scope: AiChatScope): Promise<void> => {
      const targets = selectContextPanes(resolvedPanesRef.current, effectiveActivePaneId, scope)
      for (const item of targets) {
        if (!item) continue
        const handle = resolvePaneHandle(item.pane.id)
        if (!handle || !writes.canIndex(handle.documentId)) continue
        await ragIndexer
          .ensureDocumentIndexed(handle, { priorityPages: [handle.getPageNumber()] })
          .catch(() => {})
      }
    },
    [effectiveActivePaneId, resolvePaneHandle, writes, ragIndexer]
  )

  const handleJumpToCitation = useCallback(
    (citation: AiMessageCitation, quote?: string): void => {
      closePeek()
      jump({ id: citation.documentId, page: citation.pageNumber, citation, quote })
    },
    [closePeek, jump]
  )

  const closeTool = () => setTool(null)
  const openToolDocument = (id: string) => { closeTool(); openWithHistory(id) }
  const openExample = () => setTool('example')
  const importFromTool = () => { closeTool(); importPdf() }
  function startFocus() {
    const handle = resolvePaneHandle(effectiveActivePaneId)
    closeTool()
    if (!handle?.getPageCount()) return library.reportError('请等待文献加载完成。')
    setFocusReader(handle)
  }
  const openResearch = () => { closeTool(); setResearchDesk({}) }
  const commands: Command[] = [
    { title: '科研工作台', detail: '多篇对比矩阵、证据库、主题笔记、综述与导出', run: openResearch },
    ...(activeDocument ? [
      { title: '段落精读与校对', detail: '对照原文、检查术语和数字、锁定译文、恢复修订历史', run: startFocus },
      { title: '批注与笔记', detail: '查看本篇高亮及笔记', run: () => { closeTool(); setImmersiveDocument(null); setAnnotationsOpen(true) } },
      { title: '引用格式', detail: '复制 BibTeX 或引用', run: () => { closeTool(); setCitationOpen(true) } }
    ] : []),
    { title: '智能文献集合', detail: '按收藏、阅读状态、标签、批注和译文覆盖筛选', run: () => setTool('collections') },
    { title: '翻译任务中心', detail: '查看页级进度、失败与缓存', run: () => { closeTool(); center.setOpen(true) } },
    { title: '翻译与 AI 引擎', detail: '设置模型、测试连接与密钥服务', run: () => { closeTool(); setSettingsOpen(true) } },
    { title: '打开 PDF', detail: '从本机导入文献', run: importFromTool },
    { title: '体验示例论文', detail: '离线双语示例，无需配置', run: openExample }
  ]

  const openPaneSummaries = useMemo(
    () =>
      resolvedPanes.map((item, index) => ({
        paneId: item.pane.id,
        label: formatPaneSlotLabel(index, resolvedPanes.length),
        title: item.document.displayTitle || item.document.originalFilename
      })),
    [resolvedPanes]
  )

  const activePaneLabel = useMemo(() => {
    if (resolvedPanes.length < 2) return null
    const index = resolvedPanes.findIndex(item => item.pane.id === effectiveActivePaneId)
    return formatPaneSlotLabel(index >= 0 ? index : 0, resolvedPanes.length)
  }, [resolvedPanes, effectiveActivePaneId])

  const openPaneAnnotationSummaries = useMemo(
    () =>
      resolvedPanes.map((item, index) => ({
        paneId: item.pane.id,
        documentId: item.document.id,
        label: formatPaneSlotLabel(index, resolvedPanes.length),
        title: item.document.displayTitle || item.document.originalFilename,
        annotationCount: (annotationsByDocId.get(item.document.id) ?? []).length
      })),
    [resolvedPanes, annotationsByDocId]
  )

  const effectiveSelectionPaneLabel = useMemo(() => {
    if (!isCompareMode) return null
    const targetPaneId = effectiveSelection?.paneId ?? peekPaneIdRef.current ?? effectiveActivePaneId
    const index = resolvedPanes.findIndex(item => item.pane.id === targetPaneId)
    if (index < 0) return activePaneLabel
    return formatPaneSlotLabel(index, resolvedPanes.length)
  }, [isCompareMode, effectiveSelection?.paneId, effectiveActivePaneId, resolvedPanes, activePaneLabel, peekPaneIdRef])

  const handleFocusPaneAtPoint = useCallback((clientX: number, clientY: number): void => {
    const panels = workspaceRef.current?.querySelectorAll<HTMLElement>('.reader-panel[data-pane-id]')
    if (!panels || panels.length === 0) return
    let hitPaneId: string | null = null
    let horizontalFallbackId: string | null = null
    for (const panel of panels) {
      const rect = panel.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      const paneId = panel.dataset.paneId ?? null
      if (!paneId) continue
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        hitPaneId = paneId
        break
      }
      if (clientX >= rect.left && clientX <= rect.right && !horizontalFallbackId) {
        horizontalFallbackId = paneId
      }
    }
    const targetId = hitPaneId ?? horizontalFallbackId
    if (targetId) {
      setActivePaneId(prev => (prev === targetId ? prev : targetId))
    }
  }, [setActivePaneId])

  const activeWebTab = useMemo(
    () => (activeWebTabId ? webTabs.find(tab => tab.id === activeWebTabId) ?? null : null),
    [activeWebTabId, webTabs]
  )

  useEffect(() => {
    if (activeWebTab) {
      if (aiChatOpen && aiChatDrawerExpanded && aiChatDockMode === 'floating') {
        autoDockedForWebTabRef.current = true
        setAiChatDockMode('dock-right')
      }
    } else {
      void window.paperflow.setWebTabBounds({ tabId: null, visible: false }).catch(() => {})
      if (autoDockedForWebTabRef.current) {
        autoDockedForWebTabRef.current = false
        if (aiChatDockMode === 'dock-right') {
          setAiChatDockMode('floating')
        }
      }
    }
  }, [activeWebTab, aiChatOpen, aiChatDrawerExpanded, aiChatDockMode])

  const isWebTabObstructed = Boolean(
    center.open ||
    settingsOpen ||
      appSettingsSection !== null ||
      webPdfModal.open ||
      editingFolder !== null ||
      citationOpen ||
      onboardingOpen ||
      themeMenuOpen ||
      dropActive ||
      aiDockMetrics.hasModalOverlay ||
      (aiChatOpen && aiChatDrawerExpanded && aiChatDockMode === 'floating')
  )

  const webPaneInsetLeftPx =
    aiDockMetrics.open && aiDockMetrics.drawerExpanded && aiDockMetrics.dockMode === 'dock-left'
      ? aiDockMetrics.dockWidth
      : 0
  const webPaneInsetRightPx =
    (aiDockMetrics.open && aiDockMetrics.drawerExpanded && aiDockMetrics.dockMode === 'dock-right'
      ? aiDockMetrics.dockWidth
      : 0) + (annotationsOpen && hasDocument ? 320 : 0)

  const workspaceClasses = ['workspace']
  if (dropActive) workspaceClasses.push('workspace--drop-active')
  if (libraryCollapsed) workspaceClasses.push('workspace--library-collapsed')
  if (activeWebTab) {
    workspaceClasses.push('workspace--reading-single')
  } else if (isCompareMode) {
    workspaceClasses.push('workspace--reading-compare')
  } else if (hasDocument) {
    workspaceClasses.push(
      viewMode === 'dual'
        ? 'workspace--reading-dual'
        : viewMode === 'translation'
          ? 'workspace--reading-translation'
          : 'workspace--reading-single'
    )
  } else {
    workspaceClasses.push('workspace--reading-empty')
  }

  const workspaceStyle: CSSProperties = {
    '--library-col-width': libraryCollapsed ? '0px' : `${libraryWidthPx}px`,
    ...(!activeWebTab && !isCompareMode && hasDocument && viewMode === 'dual' && dualSplitRatio !== null
      ? {
          '--dual-left-fr': `${dualSplitRatio}fr`,
          '--dual-right-fr': `${Number((1 - dualSplitRatio).toFixed(4))}fr`
        }
      : {})
  } as CSSProperties

  const renderPrimaryReaderToolbar = (): React.JSX.Element => (
    <ReaderToolbar
      pageNumber={mirrorState.currentPage}
      pageCount={mirrorState.pageCount}
      scale={mirrorState.scale}
      disabled={mirrorState.toolbarDisabled}
      cropMargins={mirrorState.cropMargins}
      onNavigate={page => { remember(); handleJumpToPage(page) }}
      onScale={next => toolbarActionsRef.current?.setScale(next)}
      onFitWidth={() => toolbarActionsRef.current?.fitWidth()}
      onToggleCropMargins={() => toolbarActionsRef.current?.toggleCropMargins()}
    />
  )

  return (
    <div
      className="app-shell"
      data-immersive={immersive || undefined}
      data-onboarding-ready={onboardingReady ? 'true' : 'false'}
      onDragOver={onShellDragOver}
      onDrop={onShellDrop}
    >
      <WorkspaceHeader
        pendingTasks={center.outstanding.size}
        onCommands={() => setTool('commands')}
        onOpenResearch={openResearch}
        commandsKey={shortcuts.commands}
        onOpenTasks={() => center.setOpen(true)}
        onEnterImmersive={activeWebTab ? undefined : () => setImmersiveDocument(selectedDocumentId)}
        immersiveShortcut={shortcuts.toggleImmersive}
        libraryCollapsed={libraryCollapsed}
        onToggleLibrary={() => setLibraryCollapsed(collapsed => !collapsed)}
        researchBadgeLabel={researchBadgeLabel}
        onOpenOnboarding={() => setOnboardingOpen(true)}
        hasDocument={hasDocument}
        isCompareMode={isCompareMode}
        activePaneLabel={activePaneLabel}
        activeDocument={activeDocument}
        documentScope={documentScope}
        onOpenScopeGlossary={folderId => {
          if (folderId) {
            setEditingFolderId(folderId)
          } else {
            setSettingsOpen(true)
          }
        }}
        annotationsOpen={annotationsOpen}
        annotationCount={activeAnnotations.length}
        onToggleAnnotations={() => setAnnotationsOpen(open => !open)}
        citationOpen={citationOpen}
        onOpenCitation={() => setCitationOpen(true)}
        headerEnginePill={headerEnginePill}
        onOpenEngineSettings={() => {
          setSettingsFocusSection('default')
          setSettingsOpen(true)
        }}
        themeMenuRef={themeMenuRef}
        theme={theme}
        themeMenuOpen={themeMenuOpen}
        onToggleThemeMenu={() => setThemeMenuOpen(open => !open)}
        onSelectTheme={nextTheme => {
          setTheme(nextTheme)
          setThemeMenuOpen(false)
        }}
        aiChatOpen={aiChatOpen}
        onToggleAiChat={() => {
          if (!aiChatOpen) {
            setAiChatOpen(true)
            setAiChatDrawerExpanded(true)
          } else {
            setAiChatOpen(false)
          }
        }}
        appSettingsOpen={appSettingsSection !== null}
        onOpenAppSettings={() => setAppSettingsSection('storage')}
      />
      {openTabs.length > 0 || webTabs.length > 0 || hasDocument ? (
        <WorkspaceTabsBar
          openTabs={openTabs}
          webTabs={webTabs}
          activeWebTabId={activeWebTab?.id ?? null}
          activeDocument={activeDocument}
          resolvedPanes={resolvedPanes}
          translatingPagesByDocId={translatingPagesByDocId}
          hasSelectedDocument={Boolean(library.selected)}
          isCompareMode={isCompareMode}
          shownTitle={shownTitle}
          outlineOpen={mirrorState.outlineOpen}
          searchOpen={mirrorState.searchOpen}
          toolbarDisabled={mirrorState.toolbarDisabled}
          viewMode={viewMode}
          fullSummary={fullSummary}
          translatingPage={translatingPage}
          batchQueue={batchQueue}
          failedPages={failedPages}
          onRetryFailed={() => {
            if (!failedPages) return
            const task = center.tasks.find(t => t.documentId === selectedDocumentId)
            const pages = Object.keys(failedPages).map(Number)
            if (task && pages.every(page => task.failed.includes(page))) {
              center.scheduler.action(task.documentId, 'retry', pages)
            } else void handleTranslateBatch(1, { retry: failedPages })
          }}
          isCurrentFullyTranslated={isCurrentFullyTranslated}
          hasCurrentLayout={Boolean(currentLayout)}
          currentProgressTotal={currentProgress.total}
          isCurrentNoText={isCurrentNoText}
          currentPage={mirrorState.currentPage}
          pageCount={mirrorState.pageCount}
          batchOptionsOpen={batchOptionsOpen}
          batchRangeDraft={batchRangeDraft}
          batchSkipReferences={batchSkipReferences}
          translationExportOpen={translationExportOpen}
          exportingTranslation={exportingTranslation}
          scrollSyncLocked={scrollSyncLocked}
          libraryCollapsed={libraryCollapsed}
          libraryImporting={library.importing}
          history={{ back, forward, travel }}
          onOpenDocument={openWithHistory}
          onSelectWebTab={tabId => setActiveWebTabId(tabId)}
          onCloseWebTab={handleCloseWebTab}
          onOpenInSplit={handleOpenInSplit}
          onCloseTab={handleCloseTab}
          onCloseAllTabs={handleCloseAllTabs}
          onPromoteTemporaryDocument={docId => handlePromoteTemporaryDocument(docId, targetImportFolderId)}
          onDiscardTemporaryDocument={handleDiscardTemporaryDocument}
          onToggleOutline={() => {
            if (viewMode === 'translation') setViewMode('dual')
            toolbarActionsRef.current?.toggleOutline()
          }}
          onToggleSearch={() => {
            toolbarActionsRef.current?.toggleSearch()
          }}
          onChangeViewMode={mode => setViewMode(mode, true)}
          onCancelTranslation={() => handleCancelTranslation()}
          onTranslatePage={(pageNumber, force) => {
            void handleTranslatePage(pageNumber, force)
          }}
          onTranslateBatch={(startPage, options) => {
            const doc = library.selected
            if (!doc?.pageCount || doc.isTemporary || !center.configured) {
              void handleTranslateBatch(startPage, options)
              return
            }
            setBatchOptionsOpen(false)
            const range = options?.rangeText?.trim() || `${startPage}-${doc.pageCount}`
            if (!center.scheduler.start([doc.id], range, Boolean(options?.skipReferences))) {
              center.setOpen(true)
            }
          }}
          onToggleBatchOptions={() => {
            setTranslationExportOpen(false)
            setBatchRangeDraft(curr =>
              curr.trim() ? curr : `${mirrorState.currentPage}-${mirrorState.pageCount}`
            )
            setBatchOptionsOpen(open => !open)
          }}
          onChangeBatchRangeDraft={setBatchRangeDraft}
          onChangeBatchSkipReferences={setBatchSkipReferences}
          onToggleTranslationExport={() => {
            setBatchOptionsOpen(false)
            setTranslationExportOpen(open => !open)
          }}
          onExportTranslationDocument={format => {
            void handleExportTranslationDocument(format)
          }}
          onToggleScrollSyncLocked={() => setScrollSyncLocked(locked => !locked)}
          onImportPdf={importPdf}
          onToggleCompareMode={handleToggleCompareMode}
        />
      ) : null}
      {immersive && <ImmersiveBar title={activeDocument?.displayTitle ?? library.selected?.displayTitle ?? ''}
        onExit={() => setImmersiveDocument(null)} />}
      <main
        ref={workspaceRef}
        className={workspaceClasses.join(' ')}
        style={workspaceStyle}
        onDragEnter={onWorkspaceDragEnter}
        onDragOver={onWorkspaceDragOver}
        onDragLeave={onWorkspaceDragLeave}
        onDrop={onWorkspaceDrop}
      >
        <LibraryPanel
          originalIndex={originalIndex}
          documents={library.documents}
          temporaryDocuments={library.temporaryDocuments}
          pendingWebImports={pendingWebImports}
          recentlyImportedDocId={recentlyImportedDocId}
          noticeAction={libraryNoticeAction}
          folders={library.folders}
          activeFolderId={activeFolderId}
          readerProgress={library.readerProgress}
          recentIds={library.recentIds}
          searchRevision={searchRevision}
          recommendedTags={researchProfile?.recommendedTags ?? []}
          selectedId={library.selected?.id}
          secondarySelectedId={isCompareMode ? resolvedPanes[1]?.document.id : undefined}
          openPaneLabels={openPaneLabels}
          translatingPagesByDocId={translatingPagesByDocId}
          viewedDocuments={viewedLibraryDocuments}
          loading={library.loading}
          loadError={library.loadError}
          importing={library.importing}
          error={library.error}
          errorDetails={library.errorDetails}
          notice={library.notice}
          onImport={importPdf}
          onOpenWebPdf={() => setWebPdfModal({ open: true })}
          onImportFolder={parentId => void library.importFolder(parentId)}
          onRetry={retryLibrary}
          onSelect={openWithHistory}
          onOpenInSplit={handleOpenInSplit}
          onSelectFolder={setActiveFolderId}
          onOpenFolderSettings={folderId => setEditingFolderId(folderId)}
          onCreateFolder={library.createFolder}
          onUpdateFolder={library.updateFolder}
          onDeleteFolder={library.deleteFolder}
          onRename={library.renameDocument}
          onAutoDetectTitle={handleAutoDetectTitle}
          onUpdateMeta={library.updateDocumentMeta}
          onPromoteTemporary={handlePromoteTemporaryDocument}
          onDeleteTemporary={handleDiscardTemporaryDocument}
          onClearTemporary={async () => {
            await handleClearTemporaryDocuments()
          }}
          onVerifyPendingImport={pendingId => {
            void handleVerifyPendingImport(pendingId)
          }}
          onRetryPendingImport={handleRetryPendingImport}
          onRemovePendingImport={handleRemovePendingImport}
          onBatchMoveToFolder={handleBatchMoveToFolder}
          onBatchAddTag={handleBatchAddTag}
          onJumpToSearchHit={handleJumpToSearchHit}
          onRefresh={library.refresh}
          onDelete={library.deleteDocument}
          onResetLibrary={async () => {
            const ok = await library.resetLibrary()
            if (ok) {
              autoTranslateEvaluatedRef.current.clear()
              autoTranslateInFlightRef.current.clear()
              autoTranslateRequestedDocumentRef.current = null
              settingsFromUnconfiguredPromptRef.current = null
              setOpenTabIds([])
              setSplitPanes([])
              setLastClosedDocumentId(null)
              resetWebImports()
              setExpandedPaneId(null)
              resetOpenReaderOverlays()
              setDocViewModes({})
              try {
                localStorage.removeItem(DOC_VIEW_MODES_STORAGE_KEY)
              } catch {
                // 忽略存储清除限制
              }
            }
            return ok
          }}
          backingUp={backingUp}
          onExportBackup={include => void handleExportBackup(include)}
          onImportBackup={() => void handleImportBackup()}
          onExportFolderPdfs={input => void handleExportFolderPdfs(input)}
          onExportFolderBibtex={input => void handleExportFolderBibtex(input)}
          exportIncludeNotes={exportIncludeNotes}
          onToggleExportIncludeNotes={setExportIncludeNotes}
          onDismissError={library.dismissErrors}
          onDismissNotice={() => {
            clearImportNotice()
            library.dismissNotice()
          }}
          onReportError={library.reportError}
          sidebarCollapsed={libraryCollapsed}
          appSettingsOpen={Boolean(appSettingsSection)}
          onOpenAppSettings={section => setAppSettingsSection(section ?? 'storage')}
          appUpdate={appUpdate}
        />
        {!libraryCollapsed ? (
          <div
            className="library-sidebar-resizer"
            data-testid="library-sidebar-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整左侧文献库宽度"
            aria-valuenow={libraryWidthPx}
            aria-valuemin={MIN_LIBRARY_WIDTH_PX}
            aria-valuemax={MAX_LIBRARY_WIDTH_PX}
            title="左右拖拽调整文献库宽度，双击恢复默认"
            onPointerDown={handleLibraryResizerPointerDown}
            onPointerMove={handleLibraryResizerPointerMove}
            onPointerUp={handleLibraryResizerPointerUp}
            onPointerCancel={handleLibraryResizerPointerUp}
            onDoubleClick={() => setLibraryWidthPx(DEFAULT_LIBRARY_WIDTH_PX)}
          />
        ) : null}
        {activeWebTab ? (
          <EmbeddedWebPane
            tab={activeWebTab}
            obstructed={isWebTabObstructed}
            insetLeftPx={webPaneInsetLeftPx}
            insetRightPx={webPaneInsetRightPx}
            onNavigate={action => {
              void window.paperflow.navigateWebTab({ tabId: activeWebTab.id, action }).catch(() => {})
            }}
            onOpenExternal={url => {
              void window.paperflow.openExternalUrl(url).catch(() => {})
            }}
            onClose={() => handleCloseWebTab(activeWebTab.id)}
          />
        ) : isCompareMode && primaryPane ? (
          <div className="split-panes-stage-wrap">
          {stageOverflow.left ? <div className="split-stage-fade split-stage-fade--left" aria-hidden="true" /> : null}
          {stageOverflow.right ? <div className="split-stage-fade split-stage-fade--right" aria-hidden="true" /> : null}
          <div
            ref={splitStageRef}
            className="split-panes-stage"
            data-testid="split-panes-stage"
            data-pane-count={resolvedPanes.length}
          >
            <section
              ref={readerPanelRef}
              className={`reader-panel reader-panel--primary${
                effectiveActivePaneId === primaryPane.pane.id ? ' is-pane-focused' : ''
              }${primaryPaneViewMode === 'dual' ? ' is-pane-dual' : ''}${
                effectiveExpandedPaneId === primaryPane.pane.id ? ' is-pane-expanded' : ''
              }${effectiveExpandedPaneId && effectiveExpandedPaneId !== primaryPane.pane.id ? ' is-pane-dimmed' : ''}`}
              data-testid="split-pane-primary"
              data-pane-index={0}
              data-pane-id={primaryPane.pane.id}
              data-document-id={primaryPane.document.id}
              data-pane-view-mode={primaryPaneViewMode}
              data-pane-expanded={effectiveExpandedPaneId === primaryPane.pane.id ? 'true' : 'false'}
              style={{ '--pane-weight': primaryPane.pane.weight } as CSSProperties}
              aria-label="左栏 PDF 阅读器"
              onMouseDown={() => setActivePaneId(primaryPane.pane.id)}
              onDragOver={event => handlePaneDragOver(primaryPane.pane.id, event)}
              onDragLeave={event => handlePaneDragLeave(primaryPane.pane.id, event)}
              onDrop={event => handlePaneDrop(primaryPane.pane.id, event)}
            >
              <div className="split-pane-header">
                <div className="split-pane-header__left">
                  <div
                    className="split-pane-header__drag-zone"
                    draggable
                    data-testid="pane-drag-handle-0"
                    title="按住此区域拖拽到其它分栏可互换或重排位置"
                    onDragStart={event => {
                      event.dataTransfer.setData(PANE_DRAG_MIME, primaryPane.pane.id)
                      event.dataTransfer.setData(DOC_DRAG_MIME, primaryPane.document.id)
                      event.dataTransfer.effectAllowed = 'move'
                      setActiveWorkspaceDrag({
                        kind: 'pane',
                        paneId: primaryPane.pane.id,
                        documentId: primaryPane.document.id
                      })
                    }}
                    onDragEnd={() => setActiveWorkspaceDrag(null)}
                  >
                    <span className="split-pane-header__grip" aria-hidden="true">
                      ⋮⋮
                    </span>
                    <span className="split-pane-header__badge">
                      {formatPaneSlotLabel(0, resolvedPanes.length)}
                    </span>
                  </div>
                  <select
                    className="split-pane-header__select"
                    data-testid="primary-pane-select"
                    aria-label="切换左栏文献"
                    value={primaryPane.document.id}
                    onChange={event => {
                      const nextId = event.target.value
                      setSplitPanes(prev =>
                        prev.map(p => (p.id === primaryPane.pane.id ? { ...p, documentId: nextId } : p))
                      )
                      library.select(nextId)
                    }}
                  >
                    {library.documents.map(doc => (
                      <option key={doc.id} value={doc.id}>
                        {doc.displayTitle || doc.originalFilename}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="split-pane-header__right">
                  <div className="split-pane-mode-switcher" role="group" aria-label="左栏视图模式">
                    {(
                      [
                        { id: 'source', short: '原', full: '原文模式' },
                        { id: 'dual', short: '双', full: '双栏对照' },
                        { id: 'translation', short: '译', full: '纯译文' }
                      ] as const
                    ).map(mode => (
                      <button
                        key={mode.id}
                        type="button"
                        data-testid={`pane-mode-0-${mode.id}`}
                        className={primaryPaneViewMode === mode.id ? 'is-selected' : undefined}
                        aria-label={`左栏${mode.full}`}
                        aria-pressed={primaryPaneViewMode === mode.id}
                        title={mode.full}
                        onClick={() => handleChangePaneViewMode(primaryPane.pane.id, mode.id)}
                      >
                        {mode.short}
                      </button>
                    ))}
                  </div>
                  {primaryPaneViewMode !== 'source' ? (
                    <>
                      {translatingPage !== null || batchQueue ? (
                        <button
                          type="button"
                          className="split-pane-header__translate-btn is-danger"
                          data-testid="pane-translate-btn-0"
                          aria-label="取消左栏翻译"
                          onClick={() => handleCancelTranslation()}
                        >
                          取消
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={
                            isCurrentFullyTranslated
                              ? 'split-pane-header__translate-btn'
                              : 'split-pane-header__translate-btn is-primary'
                          }
                          data-testid="pane-translate-btn-0"
                          aria-label={`左栏${isCurrentFullyTranslated ? '重译本页' : '翻译本页'}`}
                          title={
                            isCurrentFullyTranslated
                              ? '忽略本页本地 SQLite 缓存并重新调用翻译引擎'
                              : '翻译左栏当前这一页'
                          }
                          disabled={!currentLayout || currentProgress.total === 0 || isCurrentNoText}
                          onClick={() => {
                            void handleTranslatePage(mirrorState.currentPage, isCurrentFullyTranslated)
                          }}
                        >
                          {isCurrentFullyTranslated ? '重译' : '翻译'}
                        </button>
                      )}
                      {primaryPaneViewMode === 'dual' ? (
                        <button
                          type="button"
                          className={`split-pane-header__icon-btn${scrollSyncLocked ? ' is-active' : ''}`}
                          data-testid="pane-sync-toggle-0"
                          aria-label="左栏滚动同步锁定"
                          aria-pressed={scrollSyncLocked}
                          title={scrollSyncLocked ? '已锁定同步滚动（点击解锁）' : '已解锁自由滚动（点击锁定）'}
                          onClick={() => setScrollSyncLocked(locked => !locked)}
                        >
                          <LockIcon locked={scrollSyncLocked} />
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  <button
                    type="button"
                    className={`split-pane-header__outline-btn${mirrorState.outlineOpen ? ' is-active' : ''}`}
                    data-testid="pane-outline-btn-0"
                    aria-label="左栏文档目录"
                    aria-expanded={mirrorState.outlineOpen}
                    title="左栏文档目录 (聚焦本栏按 O)"
                    disabled={mirrorState.toolbarDisabled}
                    onClick={() => {
                      setActivePaneId(primaryPane.pane.id)
                      if (primaryPaneViewMode === 'translation') {
                        handleChangePaneViewMode(primaryPane.pane.id, 'dual')
                      }
                      toolbarActionsRef.current?.toggleOutline()
                    }}
                  >
                    <PaneOutlineIcon />
                    <span className="split-pane-header__btn-label">目录</span>
                  </button>
                  <button
                    type="button"
                    className={`split-pane-header__icon-btn${mirrorState.searchOpen ? ' is-active' : ''}`}
                    aria-label="左栏文内搜索"
                    aria-expanded={mirrorState.searchOpen}
                    title="文内搜索"
                    disabled={mirrorState.toolbarDisabled}
                    onClick={() => {
                      setActivePaneId(primaryPane.pane.id)
                      toolbarActionsRef.current?.toggleSearch()
                    }}
                  >
                    <PaneSearchIcon />
                  </button>
                  <button
                    type="button"
                    className={`split-pane-header__icon-btn${effectiveExpandedPaneId === primaryPane.pane.id ? ' is-active' : ''}`}
                    data-testid="pane-expand-btn-0"
                    aria-label={effectiveExpandedPaneId === primaryPane.pane.id ? '还原左栏多开比例' : '临时放大左栏'}
                    aria-pressed={effectiveExpandedPaneId === primaryPane.pane.id}
                    title={effectiveExpandedPaneId === primaryPane.pane.id ? '还原多开分栏比例' : '临时放大本栏聚焦精读'}
                    onClick={() =>
                      setExpandedPaneId(curr => (curr === primaryPane.pane.id ? null : primaryPane.pane.id))
                    }
                  >
                    <PaneExpandIcon expanded={effectiveExpandedPaneId === primaryPane.pane.id} />
                  </button>
                  <button
                    type="button"
                    className="split-pane-header__icon-btn"
                    data-testid="close-primary-pane-btn"
                    aria-label="关闭左栏"
                    title="关闭左栏"
                    onClick={() => {
                      const next = closeSplitPane(resolvedPanes.map(r => r.pane), primaryPane.pane.id)
                      setSplitPanes(next)
                      setActivePaneId(next[0].id)
                      syncPrimarySelected(next)
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
              <div className={`split-pane-body split-pane-body--${primaryPaneViewMode}`}>
                <div className="split-pane-source-slot">
                  <PdfViewer
                    saveProgress={writes.saveProgress}
                    key={primaryPane.document.id}
                    document={primaryPane.document}
                    layoutKey={primaryPaneViewMode + (immersive ? '-immersive' : '')}
                    translationPageNumbers={primaryPaneViewMode === 'source' ? undefined : visibleTranslationPages}
                    onKeyboardNavigate={primaryPaneViewMode === 'translation' ? navigatePrimaryReader : undefined}
                    onRevealSearch={primaryPaneViewMode === 'translation' ? () => handleChangePaneViewMode(primaryPane.pane.id, 'dual') : undefined}
                    isActivePane={effectiveActivePaneId === primaryPane.pane.id}
                    shortcuts={shortcuts}
                    onPageCount={library.refresh}
                    onBeforeJump={remember}
                    onActivePage={handleActivePage}
                    onPageLayout={handlePageLayout}
                    onPageBackdrop={handlePageBackdrop}
                    onScrollRootChange={setPdfScrollEl}
                    onMirrorStateChange={setMirrorState}
                    cancelNavigationRef={cancelNavigationRef}
                    navigateToPageRef={navigateToPageRef}
                    analyzePageRef={analyzePageRef}
                    extractPageTextRef={extractPageTextRef}
                    extractCitationSourceRef={extractCitationSourceRef}
                    renderRegionPreviewRef={renderRegionPreviewRef}
                    toolbarActionsRef={toolbarActionsRef}
                    hideFloatingPill={primaryPaneViewMode !== 'source'}
                    annotationsByPage={primaryAnnotationsByPage}
                    editingAnnotationId={editingAnnotation?.paneId === primaryPane.pane.id ? editingAnnotation.annotationId : null}
                    activeSentence={activeSourceSentence}
                    hoveredSentence={hoveredSourceSentence}
                    onSourceSentenceInteract={handleLeftSourceInteract}
                    onSourceSentenceHover={handleLeftSourceHover}
                    onAnnotationClick={ann => handlePaneAnnotationClick(primaryPane.pane.id, ann)}
                    onOutlineNavigate={handleOutlineNavigate}
                  />
                </div>
                {primaryPaneViewMode !== 'source' ? (
                  <TranslationPanel
                    hasDocument
                    documentId={primaryPane.document.id}
                    onVisiblePagesChange={handleTranslationVisiblePages}
                    onCurrentPageChange={primaryPaneViewMode === 'translation' ? handleTranslationCurrentPage : undefined}
                    mirror={mirrorState}
                    layouts={layouts}
                    backdrops={backdrops}
                    translationsByPage={translationsByPage}
                    translatingPage={translatingPage}
                    retranslatingBlockKeys={retranslatingBlockKeys}
                    translationError={translationError}
                    staleScopeNotice={staleScopeNotice}
                    onRefreshStalePage={pageNumber => {
                      void handleTranslatePage(pageNumber, true)
                    }}
                    onRetranslateBlock={(pageNumber, blockKey) => {
                      void handleRetranslateBlock(pageNumber, blockKey)
                    }}
                    onEditBlockTranslation={handleEditBlockTranslation}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onRetryCurrent={page => void handleTranslatePage(page, false)}
                    onDismissTranslationError={() => setTranslationError(null)}
                    scrollRef={setTranslationScrollEl}
                    activePageNumber={translationActivePageNumber}
                    activeSentenceIds={translationActiveSentenceIds}
                    hoveredPageNumber={hoveredLink?.pageNumber ?? null}
                    hoveredSentenceIds={hoveredSentenceIds}
                    annotationsByPage={primaryAnnotationsByPage}
                    editingAnnotationId={
                      editingAnnotation?.paneId === primaryPane.pane.id ? editingAnnotation.annotationId : null
                    }
                    onAnnotationClick={ann => handlePaneAnnotationClick(primaryPane.pane.id, ann)}
                    onSelectTargetSentences={handleRightSentenceSelect}
                    onHoverTargetSentences={handleRightSentenceHover}
                    onZoomDelta={delta => toolbarActionsRef.current?.adjustScale(delta)}
                    showHeaderSpacer={primaryPaneViewMode === 'dual'}
                    bottomPill={
                      primaryPaneViewMode === 'translation' ? renderPrimaryReaderToolbar() : undefined
                    }
                  />
                ) : null}
                {primaryPaneViewMode === 'dual' ? (
                  <div className="split-pane-dual-pill-dock" data-testid="pane-dual-pill-dock-0">
                    {renderPrimaryReaderToolbar()}
                  </div>
                ) : null}
              </div>
              {dragHover?.targetPaneId === primaryPane.pane.id ? (
                <div className={`split-drop-overlay split-drop-overlay--${dragHover.zone}`} aria-hidden="true">
                  <div className="split-drop-overlay__badge">
                    {describeDropAction(dragHover.zone, dragHover.sourceKind === 'pane')}
                  </div>
                </div>
              ) : null}
            </section>
            {resolvedPanes.slice(1).map((item, offset) => {
              const index = offset + 1
              return (
                <SplitPdfPane
                  immersive={immersive}
                  saveProgress={writes.saveProgress}
                  key={item.pane.id}
                  pane={item.pane}
                  index={index}
                  totalPanes={resolvedPanes.length}
                  document={item.document}
                  allDocuments={library.documents}
                  annotationsByPage={annotationsByPageByDocId.get(item.document.id) ?? EMPTY_ANNOTATIONS_BY_PAGE}
                  editingAnnotationId={editingAnnotation?.paneId === item.pane.id ? editingAnnotation.annotationId : null}
                  isFocused={effectiveActivePaneId === item.pane.id}
                  isExpanded={effectiveExpandedPaneId === item.pane.id}
                  isDimmed={effectiveExpandedPaneId !== null && effectiveExpandedPaneId !== item.pane.id}
                  activeDropZone={dragHover?.targetPaneId === item.pane.id ? dragHover.zone : null}
                  activeDropIsPane={dragHover?.sourceKind === 'pane'}
                  translationRevision={translationRevision}
                  activeTranslatingPage={translatingPagesByDocId[item.document.id] ?? null}
                  shortcuts={shortcuts}
                  translationActions={translationActions}
                  onAnalyzedPageLayout={(docId, pageNum, layout) => {
                    if (writes.canIndex(docId)) ragIndexer.indexAnalyzedPage(docId, pageNum, layout)
                  }}
                  toolbarActionsRef={getPaneToolbarRef(item.pane.id)}
                  extractPageTextRef={getPaneExtractTextRef(item.pane.id)}
                  onFocus={() => setActivePaneId(item.pane.id)}
                  onSelectDocument={nextId => {
                    setOpenTabIds(prev => (prev.includes(nextId) ? prev : [...prev, nextId]))
                    setSplitPanes(prev =>
                      prev.map(p => (p.id === item.pane.id ? { ...p, documentId: nextId } : p))
                    )
                  }}
                  onChangeViewMode={mode => handleChangePaneViewMode(item.pane.id, mode)}
                  onToggleExpand={() => setExpandedPaneId(curr => (curr === item.pane.id ? null : item.pane.id))}
                  onSelectionChange={handleSecondarySelectionChange}
                  onAnnotationClick={handlePaneAnnotationClick}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onClose={() => {
                    const next = closeSplitPane(resolvedPanes.map(r => r.pane), item.pane.id)
                    setSplitPanes(next)
                    if (effectiveActivePaneId === item.pane.id) {
                      setActivePaneId(next[Math.max(0, index - 1)]?.id ?? next[0].id)
                    }
                    syncPrimarySelected(next)
                  }}
                  onPageCount={library.refresh}
                  onBeforeJump={remember}
                  onActivePage={handleActivePage}
                  onResizerPointerDown={event => handlePaneResizerPointerDown(item.pane.id, event)}
                  onResizerPointerMove={handlePaneResizerPointerMove}
                  onResizerPointerUp={handlePaneResizerPointerUp}
                  onResetWeights={handleResetPaneWeights}
                  onDragOverPane={event => handlePaneDragOver(item.pane.id, event)}
                  onDragLeavePane={event => handlePaneDragLeave(item.pane.id, event)}
                  onDropOnPane={event => handlePaneDrop(item.pane.id, event)}
                  onRegisterStudyHandle={handleRegisterStudyHandle}
                />
              )
            })}
          </div>
          </div>
        ) : (
          <>
            <section
              ref={readerPanelRef}
              className="reader-panel reader-panel--primary"
              aria-label="PDF 阅读器"
              onMouseDown={() => setActivePaneId(primaryPaneId)}
              onDragOver={event => handlePaneDragOver(primaryPaneId, event)}
              onDragLeave={event => handlePaneDragLeave(primaryPaneId, event)}
              onDrop={event => handlePaneDrop(primaryPaneId, event)}
            >
              {library.selected ? (
                <PdfViewer
                  saveProgress={writes.saveProgress}
                  key={library.selected.id}
                  document={library.selected}
                  layoutKey={viewMode + (immersive ? '-immersive' : '')}
                  translationPageNumbers={viewMode === 'source' ? undefined : visibleTranslationPages}
                  onKeyboardNavigate={viewMode === 'translation' ? navigatePrimaryReader : undefined}
                  onRevealSearch={viewMode === 'translation' ? () => setViewMode('dual') : undefined}
                  isActivePane
                  shortcuts={shortcuts}
                  onPageCount={library.refresh}
                  onBeforeJump={remember}
                  onActivePage={handleActivePage}
                  onPageLayout={handlePageLayout}
                  onPageBackdrop={handlePageBackdrop}
                  onScrollRootChange={setPdfScrollEl}
                  onMirrorStateChange={setMirrorState}
                  cancelNavigationRef={cancelNavigationRef}
                  navigateToPageRef={navigateToPageRef}
                  analyzePageRef={analyzePageRef}
                  extractPageTextRef={extractPageTextRef}
                  extractCitationSourceRef={extractCitationSourceRef}
                  renderRegionPreviewRef={renderRegionPreviewRef}
                  toolbarActionsRef={toolbarActionsRef}
                  hideFloatingPill={viewMode !== 'source'}
                  annotationsByPage={primaryAnnotationsByPage}
                  editingAnnotationId={editingAnnotation?.paneId === primaryPaneId ? editingAnnotation.annotationId : null}
                  activeSentence={activeSourceSentence}
                  hoveredSentence={hoveredSourceSentence}
                  onSourceSentenceInteract={handleLeftSourceInteract}
                  onSourceSentenceHover={handleLeftSourceHover}
                  onAnnotationClick={ann => handlePaneAnnotationClick(primaryPaneId, ann)}
                  onOutlineNavigate={handleOutlineNavigate}
                />
              ) : library.loading ? (
                <div className="reader-placeholder" aria-busy="true"><h1>正在打开文献库</h1></div>
              ) : library.loadError ? (
                <div className="reader-placeholder">
                  <h1>无法打开文献库</h1>
                  <button type="button" className="reader-placeholder__import" onClick={retryLibrary}>重新读取文献库</button>
                </div>
              ) : (
                <EmptyReaderStage
                  libraryCount={library.allDocuments.length}
                  importing={library.importing}
                  libraryCollapsed={libraryCollapsed}
                  resumeDocument={
                    docById.get(library.recentIds[0]) ??
                    (lastClosedDocumentId ? docById.get(lastClosedDocumentId) : null) ??
                    library.documents[0] ??
                    library.allDocuments[0] ??
                    null
                  }
                  initialQuoteIndex={emptyStageVisitSeq}
                  recent={library.recentIds.slice(0, 3).flatMap(id => {
                    const document = docById.get(id)
                    return document ? [{ document, page: library.readerProgress[id] }] : []
                  })}
                  onImportPdf={importPdf}
                  onOpenWebPdf={() => setWebPdfModal({ open: true })}
                  onResumeDocument={openWithHistory}
                  onExample={openExample}
                  onExpandLibrary={() => setLibraryCollapsed(false)}
                />
              )}
              {dragHover?.targetPaneId === primaryPaneId ? (
                <div className={`split-drop-overlay split-drop-overlay--${dragHover.zone}`} aria-hidden="true">
                  <div className="split-drop-overlay__badge">
                    {library.selected
                      ? describeDropAction(dragHover.zone, dragHover.sourceKind === 'pane')
                      : '释放以打开这篇文献'}
                  </div>
                </div>
              ) : null}
            </section>
            {hasDocument && viewMode !== 'source' ? (
              <TranslationPanel
                hasDocument={hasDocument}
                documentId={selectedDocumentId}
                onVisiblePagesChange={handleTranslationVisiblePages}
                onCurrentPageChange={viewMode === 'translation' ? handleTranslationCurrentPage : undefined}
                mirror={mirrorState}
                layouts={layouts}
                backdrops={backdrops}
                translationsByPage={translationsByPage}
                translatingPage={translatingPage}
                retranslatingBlockKeys={retranslatingBlockKeys}
                translationError={translationError}
                staleScopeNotice={staleScopeNotice}
                onRefreshStalePage={pageNumber => { void handleTranslatePage(pageNumber, true) }}
                onRetranslateBlock={(pageNumber, blockKey) => { void handleRetranslateBlock(pageNumber, blockKey) }}
                onEditBlockTranslation={handleEditBlockTranslation}
                onOpenSettings={() => setSettingsOpen(true)}
                onRetryCurrent={page => void handleTranslatePage(page, false)}
                onDismissTranslationError={() => setTranslationError(null)}
                scrollRef={setTranslationScrollEl}
                activePageNumber={translationActivePageNumber}
                activeSentenceIds={translationActiveSentenceIds}
                hoveredPageNumber={hoveredLink?.pageNumber ?? null}
                hoveredSentenceIds={hoveredSentenceIds}
                annotationsByPage={primaryAnnotationsByPage}
                editingAnnotationId={
                  editingAnnotation?.paneId === primaryPaneId ? editingAnnotation.annotationId : null
                }
                onAnnotationClick={ann => handlePaneAnnotationClick(primaryPaneId, ann)}
                onSelectTargetSentences={handleRightSentenceSelect}
                onHoverTargetSentences={handleRightSentenceHover}
                onChangeSplitRatio={viewMode === 'dual' ? setDualSplitRatio : undefined}
                onZoomDelta={delta => toolbarActionsRef.current?.adjustScale(delta)}
                getSplitDragContext={getSplitDragContext}
                splitDropActive={dragHover?.targetPaneId === 'translation'}
                onDragOverSplitTarget={hasDocument ? handleTranslationDragOver : undefined}
                onDragLeaveSplitTarget={hasDocument ? handleTranslationDragLeave : undefined}
                onDropSplitTarget={hasDocument ? handleTranslationDrop : undefined}
                showHeaderSpacer={viewMode === 'dual'}
                bottomPill={
                  hasDocument && viewMode === 'translation' ? renderPrimaryReaderToolbar() : undefined
                }
              />
            ) : null}
          </>
        )}
        {!activeWebTab && hasDocument && (
          <QuickTranslatePopover
            visible={Boolean(quickTranslate.state)}
            stage={quickTranslate.state?.stage ?? 'card'}
            mode={quickTranslate.state?.mode ?? 'word'}
            queryText={quickTranslate.state?.queryText ?? ''}
            anchor={quickTranslate.state?.anchor ?? null}
            containerBounds={quickTranslateContainerBounds}
            loading={quickTranslate.state?.loading ?? false}
            result={quickTranslate.state?.result ?? null}
            error={quickTranslate.state?.error ?? null}
            onExpandTrigger={quickTranslate.expandTrigger}
            onClose={quickTranslate.dismiss}
            onRetry={quickTranslate.retry}
            onOpenSettings={() => {
              quickTranslate.dismiss()
              setAppSettingsSection('quick-translate')
            }}
            onExplain={handleExplainSelection}
            onAddGlossaryTerm={handleAddGlossaryTerm}
          />
        )}
        {!activeWebTab && hasDocument && (
          <SelectionCompanionBar
            selection={selectionCompanion}
            activeAnnotation={activeEditingAnnotation}
            explainState={explainState}
            savingAnnotation={savingAnnotation}
            referenceTargets={referenceTargets}
            peekState={peekState}
            peekPinned={peekPinned}
            returnPageNumber={returnTarget?.pageNumber ?? null}
            onCreateHighlight={handleCreateHighlight}
            onUpdateAnnotation={handleUpdateAnnotation}
            onDeleteAnnotation={handleDeleteAnnotation}
            onCloseNoteEditor={() => {
              // 跨页高亮编辑时只联动被点击页。关闭后不要把这一页的投影当成新选区。
              if (activeEditingAnnotation?.additionalPages?.length && editingAnnotation) {
                resolvePaneHandle(editingAnnotation.paneId)?.clearSelection()
                setSecondarySelection(null)
              }
              setEditingAnnotation(null)
            }}
            onExplain={handleExplainSelection}
            onSaveExplainAsNote={handleSaveExplainAsNote}
            onCloseExplain={() => {
              explainRequestIdRef.current += 1
              setExplainState(null)
            }}
            onClearSelection={() => {
              setActiveLink(null)
              setEditingAnnotation(null)
              setSecondarySelection(null)
              clearOtherSecondarySelections()
              window.getSelection()?.removeAllRanges()
            }}
            onPeekReference={handlePeekReference}
            onClosePeek={closePeek}
            onTogglePeekPin={() => setPeekPinned(p => !p)}
            onJumpToPage={(page, from) => { remember(); handleJumpToPage(page, from) }}
            onJumpToCitation={handleJumpToCitation}
            onReturnToPage={handleReturnToPage}
            glossaryScopeLabel={
              documentScope?.folderId
                ? `分类「${documentScope.folderName}」专属词库`
                : '全局翻译词库'
            }
            sourcePaneLabel={effectiveSelectionPaneLabel}
            onAddGlossaryTerm={handleAddGlossaryTerm}
            onAskAi={quoteText => {
              if (effectiveSelection?.paneId) {
                setActivePaneId(effectiveSelection.paneId)
              }
              setImmersiveDocument(null)
              setAiChatPendingQuote(quoteText)
              setAiChatOpen(true)
              setAiChatDrawerExpanded(true)
            }}
          />
        )}
        {!activeWebTab && !isCompareMode && hasDocument && viewMode === 'dual' ? (
          <div className="workspace-dual-pill-dock" data-testid="dual-centered-pill-dock">
            {renderPrimaryReaderToolbar()}
          </div>
        ) : null}
        <AiChatWidget
          open={aiChatOpen}
          dockMode={aiChatDockMode}
          drawerExpanded={aiChatDrawerExpanded}
          activeDocument={activeDocument}
          activePaneId={effectiveActivePaneId}
          activePaneLabel={activePaneLabel}
          openPaneCount={resolvedPanes.length}
          openPaneSummaries={openPaneSummaries}
          pendingQuote={aiChatPendingQuote}
          libraryDocuments={library.documents}
          temporaryDocuments={library.temporaryDocuments}
          pendingWebImports={pendingWebImports}
          onClearPendingQuote={() => setAiChatPendingQuote(null)}
          onChangeDockMode={mode => {
            autoDockedForWebTabRef.current = false
            setAiChatDockMode(mode)
          }}
          onToggleDrawerExpanded={() => setAiChatDrawerExpanded(expanded => !expanded)}
          onDockMetricsChange={setAiDockMetrics}
          onFocusPaneAtPoint={handleFocusPaneAtPoint}
          onSelectPaneId={setActivePaneId}
          onClose={() => setAiChatOpen(false)}
          onOpenSettings={() => setSettingsOpen(true)}
          collectContexts={collectChatContexts}
          collectSkillContexts={collectSkillContexts}
          onOpenRecommendedPaper={input =>
            openWebPdfWithAutoFallback({
              url: input.url,
              title: input.title,
              temporary: input.temporary,
              meta: input.meta
            })
          }
          onOpenLocalDocument={openWithHistory}
          onPromoteTemporaryDocument={docId => handlePromoteTemporaryDocument(docId, targetImportFolderId)}
          onVerifyPendingImport={pendingId => {
            void handleVerifyPendingImport(pendingId)
          }}
          onJumpToPage={page => { remember(); handleJumpToPage(page) }}
          onJumpToCitation={handleJumpToCitation}
          onPrepareRagIndex={handlePrepareRagIndex}
          onVerifyReply={message => setResearchDesk({ seed: { kind: 'ai', message } })}
          onSaveReplyAsNote={handleSaveAiReplyAsNote}
          onUsageMutated={() => {
            void refreshUsageAndBalance({ refreshBalance: false })
          }}
        />
        <AnnotationsDrawer
          open={annotationsOpen && hasDocument}
          documentId={activeDocumentId}
          annotations={activeAnnotations}
          activePaneId={effectiveActivePaneId}
          activeDocumentTitle={activeDocument?.displayTitle || activeDocument?.originalFilename || null}
          openPaneSummaries={isCompareMode ? openPaneAnnotationSummaries : undefined}
          onSelectPaneId={setActivePaneId}
          onClose={() => setAnnotationsOpen(false)}
          onSelectAnnotation={handleJumpToAnnotation}
          onCollect={annotation => setResearchDesk({ seed: { kind: 'annotation', annotation } })}
          onUpdateAnnotation={handleUpdateAnnotation}
          onDeleteAnnotation={handleDeleteAnnotation}
          onExportMarkdown={handleExportAnnotationsMarkdown}
        />
        {dropActive && (
          <div className="workspace-dropzone" role="status" aria-live="polite">
            <div className="workspace-dropzone__card">
              <strong>{dropKind === 'url' ? '释放以从网页临时阅览 PDF' : '释放以导入 PDF 文献'}</strong>
              <span>
                {dropKind === 'url'
                  ? '优先尝试开放获取直连；遇 403 / 登录墙将在主窗口内嵌标签页完成验证'
                  : '仅在本地校验并存入您的文献库，不上传任何文件'}
              </span>
            </div>
          </div>
        )}
      </main>
      {researchDesk && <ResearchDesk documents={library.documents} activeId={activeDocumentId}
        getPage={() => resolvePaneHandle(effectiveActivePaneId)?.getPageNumber() ?? 1}
        seed={researchDesk.seed} onClose={() => setResearchDesk(null)}
        onRead={(id, page, quote) => {
          const doc = docByIdRef.current.get(id)
          if (!doc) { library.reportError('文献不可用，请检查回收站。'); return }
          setResearchDesk(null)
          const query = quote.trim().replace(/\s+/g, ' ').slice(0, 120)
          handleJumpToSearchHit({ documentId: id, displayTitle: doc.displayTitle, originalFilename: doc.originalFilename,
            source: 'original', pageNumber: page, query, snippet: query })
        }} />}
      {tool === 'commands' && <CommandPalette actions={commands} onClose={closeTool} onOpen={openToolDocument}
        recent={library.recentIds.slice(0, 5).flatMap(id => docById.get(id) ?? [])}
        onHit={hit => { closeTool(); handleJumpToSearchHit(hit) }} />}
      {tool === 'collections' && <SmartCollections documents={library.documents} onOpen={openToolDocument} onClose={closeTool} />}
      {tool === 'example' && <OfflineExample onImport={importFromTool} onClose={closeTool} />}
      {focusReader && activeDocument && focusReader.documentId === activeDocument.id &&
        <FocusDialog key={activeDocument.id} handle={focusReader} doc={activeDocument}
          onClose={() => setFocusReader(null)} onSaved={(page, record) => {
            if (selectedDocumentIdRef.current === activeDocument.id) {
              setTranslationsByPage(prev => mergePageTranslationRecords(prev, page, [record]))
            }
            setTranslationRevision(n => n + 1)
          }}
          onRead={page => { setFocusReader(null); jump({ id: activeDocument.id, page }) }} />}
      {previewOffer && <ToolDialog title="预译当前阅读位置？" onClose={() => answerPreview(false)}>
        <strong>{previewOffer.title}</strong>
        <p>将第 {previewOffer.pages.join('、')} 页的待译文本及必要上下文发送给 {previewOffer.destination}，可能产生费用。只切换视图无需发送。</p>
        <div className="pf-row">
          <button onClick={() => answerPreview(false)}>只看双栏</button>
          <button onClick={() => answerPreview(true)}>同意并预译本次页码</button>
        </div>
      </ToolDialog>}
      <UsageToastLayer
        toast={usageToast}
        unconfiguredPrompt={
          isCompareMode || annotationsOpen || settingsOpen || (aiChatOpen && aiChatDrawerExpanded)
            ? null
            : unconfiguredPrompt
        }
        onDismiss={() => setUsageToast(null)}
        onDismissUnconfiguredPrompt={() => setUnconfiguredPrompt(null)}
        onOpenEngineSettings={() => {
          settingsFromUnconfiguredPromptRef.current =
            unconfiguredPrompt?.documentId ?? selectedDocumentIdRef.current
          setUnconfiguredPrompt(null)
          setSettingsFocusSection('default')
          setSettingsOpen(true)
        }}
        onOpenUsageDetails={() => {
          setUsageToast(null)
          setSettingsFocusSection('usage')
          setSettingsOpen(true)
        }}
      />
      {center.open && (
        <TranslationTaskCenter
          documents={library.documents}
          selectedId={selectedDocumentId}
          tasks={center.tasks}
          engine={engineLabel ?? '当前引擎'}
          language={center.language}
          configured={center.configured}
          usage={usageSummary}
          error={center.error}
          concurrency={center.concurrency}
          intervalMs={center.intervalMs}
          onConcurrency={center.scheduler.setConcurrency}
          onInterval={center.scheduler.setIntervalMs}
          onStart={center.scheduler.start}
          onAction={(id, action) => {
            if (action === 'read') {
              center.setOpen(false)
              openWithHistory(id)
            } else center.scheduler.action(id, action)
          }}
          onPage={(id, page) => { center.setOpen(false); jump({ id, page }) }}
          onPauseAll={center.scheduler.pauseAll}
          onClearCompleted={center.scheduler.clearCompleted}
          onClose={() => center.setOpen(false)}
          onSettings={() => {
            center.setOpen(false)
            setSettingsFocusSection('default')
            setSettingsOpen(true)
          }}
        />
      )}
      <TranslationSettingsModal
        open={settingsOpen}
        documentId={activeDocumentId}
        initialBalance={providerBalance}
        initialUsageSummary={usageSummary}
        focusSection={settingsFocusSection}
        prefetchNextPage={prefetchNextPage}
        onPrefetchNextPageChange={handlePrefetchNextPageChange}
        onClose={() => {
          settingsFromUnconfiguredPromptRef.current = null
          setSettingsOpen(false)
          setSettingsFocusSection('default')
        }}
        onBalanceUpdated={setProviderBalance}
        onUsageUpdated={setUsageSummary}
        onBeforeSave={center.scheduler.pauseAll}
        onBeforeCacheClear={id => center.scheduler.action(id, 'pause')}
        onSaved={settings => {
          invalidateTranslationSession()
          setTranslationSettings(settings)
          setTranslationError(null)
          setUnconfiguredPrompt(null)
          const pendingDocId = settingsFromUnconfiguredPromptRef.current
          settingsFromUnconfiguredPromptRef.current = null
          if (
            pendingDocId &&
            pendingDocId === selectedDocumentIdRef.current &&
            isTranslationEngineConfigured(settings)
          ) {
            autoTranslateEvaluatedRef.current.delete(pendingDocId)
            setAutoTranslateRetryTick(t => t + 1)
          }
          void refreshUsageAndBalance()
          void refreshDocumentScope(activeDocumentId)
        }}
        onDocumentCacheCleared={docId => {
          center.scheduler.action(docId, 'remove')
          forgetTranslation(docId)
          if (autoTranslateRequestedDocumentRef.current === docId) autoTranslateRequestedDocumentRef.current = null
          if (selectedDocumentIdRef.current === docId) {
            queriedCachePagesRef.current.clear()
            setTranslationsByPage(new Map())
            setTranslationError(null)
          }
          setTranslationRevision(r => r + 1)
        }}
      />
      <WebPdfModal
        open={webPdfModal.open}
        initialUrl={webPdfModal.initialUrl}
        folders={library.folders}
        defaultFolderId={targetImportFolderId}
        onClose={() => setWebPdfModal({ open: false })}
        onSubmitUrl={input => openWebPdfWithAutoFallback(input)}
      />
      <FolderSettingsModal
        open={Boolean(editingFolder)}
        folder={editingFolder}
        allFolders={library.folders}
        onClose={() => setEditingFolderId(null)}
        onSave={async input => {
          if (input.glossary !== undefined) center.scheduler.pauseAll()
          const updated = await library.updateFolder(input)
          if (updated) {
            void refreshDocumentScope(activeDocumentId)
          }
          return updated
        }}
        onDelete={async folderId => {
          const deleted = await library.deleteFolder(folderId)
          if (deleted) {
            setEditingFolderId(null)
            void refreshDocumentScope(activeDocumentId)
          }
          return deleted
        }}
        onExportFolder={folderId =>
          void handleExportFolderPdfs({
            scope: 'folder',
            folderId,
            includeAnnotations: exportIncludeNotes
          })
        }
      />
      {appSettingsSection ? (
        <ApplicationSettings
          section={appSettingsSection}
          onSelect={setAppSettingsSection}
          onClose={() => setAppSettingsSection(null)}
          temporaryCount={library.temporaryDocuments.length}
          onClearTemporaryDocuments={handleClearTemporaryDocuments}
          quickTranslateSettings={quickTranslate.settings}
          onQuickTranslateSettingsChange={quickTranslate.setSettings}
          updates={<ApplicationUpdateSettings update={appUpdate} />}
          shortcuts={(
            <ShortcutSettings
              shortcuts={shortcuts}
              onUpdateShortcut={handleUpdateShortcut}
              onSwapShortcuts={handleSwapShortcuts}
              onResetShortcut={handleResetShortcut}
              onResetAllShortcuts={handleResetAllShortcuts}
              onClose={() => setAppSettingsSection(null)}
            />
          )}
        />
      ) : null}
      <CitationModal
        open={citationOpen && hasDocument}
        document={activeDocument}
        paneLabel={isCompareMode ? activePaneLabel : null}
        extractCitationSource={() => resolvePaneHandle(effectiveActivePaneId)?.extractCitationSource() ?? Promise.resolve(null)}
        onClose={() => setCitationOpen(false)}
      />
      <ResearchOnboardingModal
        open={onboardingOpen}
        initialProfile={researchProfile}
        isFirstLaunch={!researchProfile || !researchProfile.completed}
        onClose={() => setOnboardingOpen(false)}
        onSaved={profile => {
          setResearchProfile(profile)
          setOnboardingOpen(false)
          void library.refresh()
          void window.paperflow.getTranslationSettings().then(setTranslationSettings).catch(() => {})
        }}
      />
    </div>
  )
}
