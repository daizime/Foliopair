import type { BookSummary, ResearchBook, ResearchFormat } from './research'
import type { RelatedPaperRecommendationPayload } from './related-papers'
import type { TranslationPageResponse } from './translation-failure'
export type {
  AiRecommendedPaperCandidate,
  RecommendedRelatedPaper,
  RelatedPaperRecommendationPayload,
  RelatedPaperVerificationStatus
} from './related-papers'

export type ReadingStatus = 'unread' | 'reading' | 'done'
export type ReadingTheme = 'light' | 'sepia' | 'dark'

export interface TrashEntry extends DocumentRecord {
  removedAt: string
  annotationCount: number
  translatedPages: number
}

export interface DocumentRecord {
  id: string
  originalFilename: string
  displayTitle: string
  byteSize: number
  pageCount: number | null
  importedAt: string
  starred: boolean
  tags: string[]
  folderId: string | null
  readingStatus: ReadingStatus
  isTemporary?: boolean
  sourceUrl?: string | null
}
export interface UpdateDocumentMetaInput {
  documentId: string
  starred?: boolean
  tags?: string[]
  folderId?: string | null
  readingStatus?: ReadingStatus
}
export interface LibraryFolder {
  id: string
  parentId: string | null
  name: string
  facultyId: string
  contextSummary: string
  glossary: GlossaryEntry[]
  inheritGlobalGlossary: boolean
  createdAt: string
  updatedAt: string
}
export interface CreateFolderInput {
  parentId?: string | null
  name: string
  facultyId?: string
  contextSummary?: string
  glossary?: GlossaryEntry[]
  inheritGlobalGlossary?: boolean
}
export interface UpdateFolderInput {
  id: string
  parentId?: string | null
  name?: string
  facultyId?: string
  contextSummary?: string
  glossary?: GlossaryEntry[]
  inheritGlobalGlossary?: boolean
}
export interface OriginalIndexState {
  pageCount: number | null
  indexedPages: number[]
  emptyPages: number
}
export interface IndexOriginalPagesInput {
  documentId: string
  pageCount: number
  pages: Array<{ pageNumber: number; text: string }>
}
export type LibrarySearchHitSource = 'document' | 'annotation' | 'translation' | 'original'
export type LibrarySearchScope = 'content' | 'annotation' | 'translation' | 'original'
export interface LibrarySearchHit {
  documentId: string
  query?: string
  annotationId?: string
  displayTitle: string
  originalFilename: string
  source: LibrarySearchHitSource
  pageNumber: number | null
  snippet: string
}
export interface ImportResult { status: 'imported' | 'existing'; document: DocumentRecord }
export interface ImportPdfBatchFailure {
  filename: string
  reason: string
}
export interface ImportPdfBatchResult {
  canceled: boolean
  results: ImportResult[]
  failures: ImportPdfBatchFailure[]
}
export interface ReaderState { documentId: string; pageNumber: number; scale: number; updatedAt: string }
export interface ImportPdfBytesInput {
  originalFilename: string
  bytes: Uint8Array
}

export type TranslationProviderType = 'openai-compatible' | 'cli'
export type CliPreset = 'codex' | 'gemini' | 'custom'
export type TranslatableBlockKind = 'heading' | 'paragraph' | 'caption' | 'list-item'

export interface GlossaryEntry {
  source: string
  target: string
}

export interface TranslationSettings {
  provider: TranslationProviderType
  targetLanguage: string
  glossary: GlossaryEntry[]
  openai: {
    baseUrl: string
    model: string
    embeddingModel?: string
    encryptionAvailable?: boolean
    hasApiKey: boolean
    apiKeyPreview: string | null
  }
  cli: {
    preset: CliPreset
    command: string
    model: string
    extraArgs: string[]
    timeoutSec: number
    /** 主进程已确认当前程序和参数，执行前仍会核验程序身份。 */
    authorized?: boolean
  }
}

export interface SaveTranslationSettingsInput {
  provider: TranslationProviderType
  targetLanguage: string
  glossary?: GlossaryEntry[]
  openai: {
    baseUrl: string
    model: string
    embeddingModel?: string
    /** 省略时只可复用绑定至同一 API 地址的密钥；空字符串清除；非空字符串加密保存。 */
    apiKey?: string
  }
  cli: {
    preset: CliPreset
    command: string
    model: string
    extraArgs: string[]
    timeoutSec: number
  }
}

export interface TranslationBlockInput {
  blockId: string
  kind: TranslatableBlockKind
  sourceText: string
  sourceHash: string
}

export interface TranslationContextEntry {
  kind: TranslatableBlockKind
  sourceText: string
  translatedText?: string
}

export interface TranslationPageContext {
  documentSummary?: string
  sectionHeading?: string
  precedingBlocks?: TranslationContextEntry[]
}

export interface TranslatePageInput {
  /** 发起翻译时的设置版本，仅用于识别过期的进度消息。 */
  clientRevision?: number
  documentId: string
  pageNumber: number
  blocks: TranslationBlockInput[]
  force?: boolean
  context?: TranslationPageContext
}

export interface TranslatedBlockRecord {
  blockId: string
  sourceHash: string
  translatedText: string
  providerSignature: string
  updatedAt: string
}

export interface LibraryActivity {
  id: string
  annotations: number
  translatedPages: number
}

export interface UpdateBlockTranslationInput {
  locked?: boolean
  expectedUpdatedAt?: string | null
  expectedLanguage?: string
  documentId: string
  pageNumber: number
  blockId: string
  sourceHash: string
  translatedText: string
}

export interface DocumentPageTranslations {
  pageNumber: number
  items: TranslatedBlockRecord[]
}

export type TranslationExportFormat = 'bilingual-md' | 'zh-md' | 'zh-pdf' | 'bilingual-pdf'

export interface ExportTranslationPageBlock {
  kind: TranslatableBlockKind
  sourceText: string
  translatedText: string | null
}

export interface ExportTranslationPage {
  pageNumber: number
  blocks: ExportTranslationPageBlock[]
}

export interface ExportTranslationDocumentInput {
  documentId: string
  title: string
  format: TranslationExportFormat
  pages: ExportTranslationPage[]
}

export interface ExportTranslationDocumentResult {
  canceled: boolean
  fileName?: string
  pageCount: number
  blockCount: number
}

export interface TranslatePageResult {
  documentId: string
  pageNumber: number
  items: TranslatedBlockRecord[]
  fromCacheCount: number
  translatedCount: number
  usage?: TokenUsageDelta
  latencyMs?: number
  billingKind?: ProviderBillingKind
  providerLabel?: string
  balance?: ProviderBalanceSnapshot | null
}

export interface TranslationProgressEvent {
  clientRevision?: number
  documentId: string
  pageNumber: number
  items: TranslatedBlockRecord[]
  completedCount: number
  totalCount: number
}

export type ExplainMode = 'explain' | 'formula' | 'translate'

export interface ExplainSelectionInput {
  documentId: string
  pageNumber: number
  selectedText: string
  contextText?: string
  mode: ExplainMode
}

export interface TokenUsageDelta {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export type ProviderBillingKind = 'deepseek-balance' | 'openai-generic' | 'ollama-local' | 'cli-local'

export interface ProviderBalanceSnapshot {
  supported: boolean
  billingKind: ProviderBillingKind
  provider: TranslationProviderType
  modelLabel: string
  available: boolean | null
  currency: string | null
  totalBalance: number | null
  grantedBalance: number | null
  toppedUpBalance: number | null
  fetchedAt: string
  note: string
  error?: string
}

export interface UsagePreferences {
  lowBalanceThreshold: number
  priceCurrency: 'CNY' | 'USD'
  inputPricePer1M: number | null
  outputPricePer1M: number | null
}

export interface UsageBucketStats {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  apiRequests: number
  translatedBlocks: number
  translatedPages: number
  cacheHitBlocks: number
}

export interface UsageStatsSummary {
  todayDate: string
  today: UsageBucketStats
  total: UsageBucketStats
  preferences: UsagePreferences
  updatedAt: string
}

export interface ExplainSelectionResult {
  mode: ExplainMode
  answer: string
  latencyMs: number
  usage?: TokenUsageDelta
  citations?: AiMessageCitation[]
}

export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink'

export interface AnnotationRect {
  x: number
  y: number
  width: number
  height: number
}

/** 主记录保存首页定位，后续页共用同一批注、颜色和笔记。 */
export interface AnnotationPage {
  pageNumber: number
  rects: AnnotationRect[]
  sentenceIds: string[]
}

export interface AnnotationRecord {
  id: string
  documentId: string
  pageNumber: number
  color: AnnotationColor
  quoteText: string
  note: string
  rects: AnnotationRect[]
  sentenceIds: string[]
  additionalPages?: AnnotationPage[]
  createdAt: string
  updatedAt: string
}

export interface CreateAnnotationInput {
  documentId: string
  pageNumber: number
  color: AnnotationColor
  quoteText: string
  note?: string
  rects: AnnotationRect[]
  sentenceIds?: string[]
  additionalPages?: AnnotationPage[]
}

export interface UpdateAnnotationInput {
  id: string
  color?: AnnotationColor
  note?: string
}

export interface ExportAnnotationsResult {
  canceled: boolean
  markdown: string
  count: number
  fileName?: string
}

export interface ExportBackupResult {
  canceled: boolean
  fileName?: string
  documentCount: number
  annotationCount: number
  translationCount: number
  glossaryCount: number
  researchCount?: number
}

export interface ImportBackupResult {
  canceled: boolean
  fileName?: string
  importedDocuments: number
  existingDocuments: number
  restoredAnnotations: number
  restoredTranslations: number
  restoredGlossary: number
  restoredResearch?: number
  existingResearch?: number
}

export interface ResetLibraryResult {
  deletedDocuments: number
  deletedFolders: number
}

export interface ExportFolderPdfsInput {
  scope: 'all' | 'unassigned' | 'folder'
  folderId?: string
  includeAnnotations?: boolean
}

export interface ExportFolderPdfsResult {
  canceled: boolean
  targetDir?: string
  exportedCount: number
  folderCount: number
  exportedNotesCount: number
}

export interface ImportFolderInput {
  parentFolderId?: string | null
}

export interface ImportFolderResult {
  canceled: boolean
  sourceDir?: string
  importedCount: number
  duplicateCount: number
  skippedCount: number
  createdFolderCount: number
  assignedCount: number
  folderIds: string[]
  documentIds: string[]
}

export interface DocumentTranslationScope {
  documentId: string
  folderId: string | null
  folderName: string | null
  inheritGlobalGlossary: boolean
  effectiveGlossaryCount: number
  folderGlossaryCount: number
  globalGlossaryCount: number
  scopeFingerprint: string
  effectiveGlossary: GlossaryEntry[]
}

export type ResearchStage = 'undergrad-prep' | 'master-1' | 'master-senior' | 'phd' | 'other'
export type ResearchOnboardingMode = 'direct' | 'guided' | 'skipped'
export type ResearchParadigm = 'exp' | 'theory' | 'comp' | 'design'
export type ResearchReadingGoal = 'survey' | 'reproduce' | 'writing'

export interface ResearchProfile {
  completed: boolean
  mode: ResearchOnboardingMode
  stage: ResearchStage
  facultyId: string
  selectedTrackIds: string[]
  customTopic: string
  paradigm: ResearchParadigm
  readingGoal: ResearchReadingGoal
  recommendedTags: string[]
  updatedAt: string
}

export interface SaveResearchProfileInput {
  completed: boolean
  mode: ResearchOnboardingMode
  stage: ResearchStage
  facultyId: string
  selectedTrackIds: string[]
  customTopic: string
  paradigm: ResearchParadigm
  readingGoal: ResearchReadingGoal
  recommendedTags: string[]
  applyStarterGlossary?: boolean
}

export interface TranslationTestResult {
  ok: boolean
  latencyMs: number
  testedProvider: TranslationProviderType
  testedLabel: string
  testedTarget: string
  sampleOutput?: string
  error?: string
  resolvedCommand?: string
  usage?: TokenUsageDelta
}

export type LocalAiClientStatus = 'ready' | 'gui-only' | 'not-found'

export interface DetectedLocalAiClient {
  preset: Exclude<CliPreset, 'custom'>
  name: string
  status: LocalAiClientStatus
  command: string | null
  source: string | null
  version: string | null
  hint: string
}

export interface PickCliExecutableResult {
  canceled: boolean
  filePath: string | null
}

export type AiChatRole = 'user' | 'assistant'
export type AiChatScope = 'active' | 'all-open' | 'free'

export interface RagChunkRect {
  x: number
  y: number
  width: number
  height: number
}

export interface RagChunkInput {
  chunkId: string
  pageNumber: number
  chunkOrder: number
  blockKey: string
  sectionKind: string
  sectionHeading?: string
  text: string
  sentenceIds: string[]
  rects: RagChunkRect[]
  sourceHash: string
}

export interface UpsertDocumentRagChunksInput {
  documentId: string
  pages: Array<{
    pageNumber: number
    chunks: RagChunkInput[]
  }>
}

export interface DocumentRagStatus {
  documentId: string
  indexedPages: number[]
  chunkCount: number
  embeddingModel: string | null
  embeddedChunkCount: number
}

export interface AiMessageCitation {
  refId: string
  index: number
  documentId: string
  documentTitle: string
  paneLabel?: string
  pageNumber: number
  blockKey: string
  sectionHeading?: string
  quoteText: string
  matchedQuotes?: string[]
  sentenceIds: string[]
  rects: RagChunkRect[]
}

export interface AiChatMessageRecord {
  id: string
  sessionKey: string
  role: AiChatRole
  content: string
  quoteText: string
  contextSummary: string
  createdAt: string
  citations?: AiMessageCitation[]
}

export interface AiChatContextDocument {
  documentId: string
  title: string
  paneLabel?: string
  pageNumber?: number
  excerpt?: string
}

export interface SendAiChatInput {
  requestId?: string
  sessionKey: string
  question: string
  scope: AiChatScope
  quoteText?: string
  contexts: AiChatContextDocument[]
}

export interface AiChatStreamEvent {
  requestId: string
  sessionKey: string
  delta: string
  fullText: string
  citations?: AiMessageCitation[]
}

export interface SendAiChatResult {
  userMessage: AiChatMessageRecord
  assistantMessage: AiChatMessageRecord
  latencyMs: number
  usage?: TokenUsageDelta
}

export type LiteratureSearchSort = 'relevance' | 'citations' | 'recent'

export interface SearchLiteratureInput {
  query: string
  tags?: string[]
  sort?: LiteratureSearchSort
  openAccessOnly?: boolean
  yearFrom?: number
  limit?: number
  useAiAssist?: boolean
}

export interface LiteratureSearchItem {
  id: string
  source: 'openalex' | 'arxiv'
  title: string
  authors: string[]
  year: number | null
  venue: string
  abstract: string
  citationCount: number | null
  doi: string | null
  landingUrl: string | null
  pdfUrl: string | null
  isOpenAccess: boolean
  topics: string[]
}

export interface SearchLiteratureResult {
  query: string
  effectiveQuery: string
  usedAiExpansion: boolean
  aiKeywords: string[]
  items: LiteratureSearchItem[]
  sourcesQueried: Array<'openalex' | 'arxiv'>
  warnings: string[]
}

export interface ImportLiteraturePdfInput {
  pdfUrl: string
  title: string
  tags?: string[]
  folderId?: string | null
  temporary?: boolean
}

export interface OpenWebPdfInput {
  url: string
  title?: string
  temporary?: boolean
  folderId?: string | null
  tags?: string[]
}

export type OpenWebPdfResult =
  | {
      status: 'imported' | 'existing'
      document: DocumentRecord
      resolvedPdfUrl: string
    }
  | {
      status: 'requires-web-login'
      landingUrl: string
      attemptedPdfUrl: string | null
      suggestedTitle: string | null
      reason: string
    }

export type OpenWebFetchWindowInput = OpenWebPdfInput

export type OpenWebFetchWindowResult =
  | { status: 'imported' | 'existing'; document: DocumentRecord }
  | { status: 'canceled' }

export interface WebTabBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OpenWebTabInput extends OpenWebPdfInput {
  pendingItemId?: string
}

export type EmbeddedWebTabStatus = 'loading' | 'ready' | 'downloading' | 'error'

export interface EmbeddedWebTabState {
  id: string
  initialUrl: string
  currentUrl: string
  title: string
  temporary: boolean
  folderId?: string | null
  tags?: string[]
  pendingItemId?: string
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
  status: EmbeddedWebTabStatus
  errorMessage?: string
  downloadProgress?: number
}

export interface SetWebTabBoundsInput {
  tabId: string | null
  visible: boolean
  bounds?: WebTabBounds
}

export interface NavigateWebTabInput {
  tabId: string
  action: 'back' | 'forward' | 'reload' | 'stop'
}

export type EmbeddedWebTabEvent =
  | {
      type: 'state'
      tab: EmbeddedWebTabState
    }
  | {
      type: 'captured'
      tabId: string
      status: 'imported' | 'existing'
      document: DocumentRecord
      temporary: boolean
      pendingItemId?: string
    }
  | {
      type: 'closed'
      tabId: string
      reason: 'user' | 'captured' | 'error'
      error?: string
    }

export interface PromoteTemporaryDocumentInput {
  documentId: string
  displayTitle?: string
  folderId?: string | null
  tags?: string[]
}

export interface WebPdfSettings {
  persistWebSession: boolean
  protocolRegistered: boolean
  bookmarkletCode: string
}

export interface SaveWebPdfSettingsInput {
  persistWebSession: boolean
}

export interface ProtocolOpenUrlEvent {
  url: string
  title?: string
  temporary: boolean
}

export interface SummarizeLiteratureAbstractInput {
  title: string
  abstract: string
}

export interface SummarizeLiteratureAbstractResult {
  summary: string
}

export type AiResearchSkillId =
  | 'summary-focus'
  | 'ppt-deck'
  | 'peer-review'
  | 'compare-matrix'
  | 'related-papers'
  | 'custom'

export interface CustomAiSkillRecord {
  id: string
  name: string
  description: string
  prompt: string
  createdAt: string
  updatedAt: string
}

export interface SaveCustomAiSkillInput {
  id?: string
  name: string
  description?: string
  prompt: string
}

export type AcademicSlideLayout = 'cover' | 'metrics' | 'two-column' | 'cards' | 'closing'

export interface AcademicSlideMetric {
  value: string
  label: string
  detail?: string
}

export interface AcademicSlideColumn {
  heading: string
  points: string[]
}

export interface AcademicSlideSpec {
  title: string
  subtitle?: string
  layout: AcademicSlideLayout
  bullets?: string[]
  metrics?: AcademicSlideMetric[]
  columns?: AcademicSlideColumn[]
  takeaway?: string
  speakerNotes?: string
}

export interface AcademicSlideDeck {
  deckTitle: string
  subtitle?: string
  authors?: string
  theme?: 'academic-navy'
  slides: AcademicSlideSpec[]
}

export interface RunAiSkillInput {
  requestId?: string
  sessionKey: string
  skill: AiResearchSkillId
  scope: AiChatScope
  customInstruction?: string
  customSkillName?: string
  customPrompt?: string
  contexts: AiChatContextDocument[]
}

export interface RunAiSkillResult {
  skill: AiResearchSkillId
  userMessage: AiChatMessageRecord
  assistantMessage: AiChatMessageRecord
  slideDeck?: AcademicSlideDeck
  relatedPapers?: RelatedPaperRecommendationPayload
  latencyMs: number
  usage?: TokenUsageDelta
}

export interface ExportSlideDeckResult {
  canceled: boolean
  fileName?: string
  slideCount: number
}

export interface ExportMarkdownContentResult {
  canceled: boolean
  fileName?: string
}

export interface EnrichCitationInput {
  doi?: string
  title?: string
}

export interface EnrichCitationResult {
  matched: boolean
  source: 'openalex' | null
  confidence: 'doi' | 'title' | null
  citation: {
    title: string
    authors: string[]
    year: string
    venue: string
    doi: string
  } | null
  message: string
}

export interface CitationMetadataOverride {
  title?: string
  authors?: string[]
  year?: string
  venue?: string
  doi?: string
  citeKey?: string
}

export interface ExportFolderBibtexInput {
  scope: 'all' | 'unassigned' | 'folder'
  folderId?: string
  citationsByDocId?: Record<string, CitationMetadataOverride>
}

export interface ExportFolderBibtexResult {
  canceled: boolean
  fileName?: string
  count: number
}

export interface ApplicationStorage {
  directory: string
  canMove: boolean
}

export type QuickTranslateExternalProvider = 'auto' | 'bing' | 'mymemory' | 'google'
export type QuickTranslateResultSource =
  | 'glossary'
  | 'offline-dict'
  | 'page-cache'
  | 'local-cache'
  | 'bing'
  | 'mymemory'
  | 'google'

export interface QuickTranslateSettings {
  enabled: boolean
  onlineEnabled: boolean
  preferredSource: QuickTranslateExternalProvider
  dictionaryEntryCount?: number
  dictionaryInflectionCount?: number
}

export interface SaveQuickTranslateSettingsInput {
  enabled: boolean
  onlineEnabled: boolean
  preferredSource: QuickTranslateExternalProvider
}

export interface QuickTranslateRequest {
  requestId?: string
  text: string
  mode: 'word' | 'sentence'
  targetLanguage?: string
  documentId?: string
  translatedSentence?: string
}

export interface QuickTranslateDefinitionGroup {
  pos: string
  meaning: string
}

export interface QuickTranslateContextMatch {
  term: string
  sentence: string
  matchStart: number
  matchEnd: number
}

export interface QuickTranslateResult {
  source: QuickTranslateResultSource
  cachedFrom?: Exclude<QuickTranslateResultSource, 'local-cache'>
  query: string
  translatedText: string
  phonetic?: string
  lemma?: string
  definitions?: QuickTranslateDefinitionGroup[]
  contextMatch?: QuickTranslateContextMatch
  detectedLanguage?: string
  offlineOnlyBlocked?: boolean
  glossaryScopeLabel?: string
}

export type ApplicationUpdateStatus = { currentVersion: string } & (
  | { status: 'current' | 'unsupported' }
  | { status: 'available'; latestVersion: string; canInstall: boolean }
  | { status: 'error'; message: string }
)

export interface PaperFlowAPI {
  importPdf(): Promise<ImportPdfBatchResult>
  importPdfBytes(input: ImportPdfBytesInput): Promise<ImportResult>
  listDocuments(): Promise<DocumentRecord[]>
  listTrash(): Promise<TrashEntry[]>
  restoreDocument(id: string): Promise<void>
  purgeDocument(id: string): Promise<void>
  readPdfBytes(documentId: string): Promise<Uint8Array>
  updatePageCount(documentId: string, pageCount: number): Promise<void>
  renameDocument(documentId: string, displayTitle: string): Promise<DocumentRecord>
  updateDocumentMeta(input: UpdateDocumentMetaInput): Promise<DocumentRecord>
  deleteDocument(documentId: string, temporaryOnly?: boolean): Promise<void>
  resetLibrary(): Promise<ResetLibraryResult>
  listFolders(): Promise<LibraryFolder[]>
  createFolder(input: CreateFolderInput): Promise<LibraryFolder>
  updateFolder(input: UpdateFolderInput): Promise<LibraryFolder>
  deleteFolder(folderId: string): Promise<void>
  importFolder(input?: ImportFolderInput): Promise<ImportFolderResult>
  getReaderState(documentId: string): Promise<ReaderState | null>
  saveReaderState(state: ReaderState): Promise<void>
  listReaderProgress(): Promise<Record<string, number>>
  searchLibrary(query: string, scope?: LibrarySearchScope): Promise<LibrarySearchHit[]>
  getOriginalIndex(documentId: string): Promise<OriginalIndexState>
  indexOriginalPages(input: IndexOriginalPagesInput): Promise<void>
  getTranslationSettings(): Promise<TranslationSettings>
  saveTranslationSettings(input: SaveTranslationSettingsInput): Promise<TranslationSettings>
  getDocumentTranslationScope(documentId: string): Promise<DocumentTranslationScope>
  detectLocalAiClients(): Promise<DetectedLocalAiClient[]>
  pickCliExecutable(): Promise<PickCliExecutableResult>
  testTranslationConnection(draft?: SaveTranslationSettingsInput): Promise<TranslationTestResult>
  getProviderBalance(draft?: SaveTranslationSettingsInput): Promise<ProviderBalanceSnapshot>
  getUsageSummary(): Promise<UsageStatsSummary>
  saveUsagePreferences(input: UsagePreferences): Promise<UsageStatsSummary>
  resetUsageStats(scope?: 'today' | 'all'): Promise<UsageStatsSummary>
  getPageTranslations(documentId: string, pageNumber: number): Promise<TranslatedBlockRecord[]>
  listLibraryActivity(): Promise<LibraryActivity[]>
  translationHistory(documentId: string, page: number, blockId: string): Promise<TranslatedBlockRecord[]>
  listDocumentTranslations(documentId: string): Promise<DocumentPageTranslations[]>
  translatePage(input: TranslatePageInput): Promise<TranslatePageResult>
  translatePage(input: TranslatePageInput, mode: 'outcome'): Promise<TranslationPageResponse>
  updateBlockTranslation(input: UpdateBlockTranslationInput): Promise<TranslatedBlockRecord>
  exportTranslationDocument(input: ExportTranslationDocumentInput): Promise<ExportTranslationDocumentResult>
  onTranslationProgress(listener: (event: TranslationProgressEvent) => void): () => void
  cancelTranslation(documentId?: string): Promise<void>
  clearDocumentTranslations(documentId: string): Promise<void>
  explainSelection(input: ExplainSelectionInput): Promise<ExplainSelectionResult>
  listChatMessages(sessionKey: string): Promise<AiChatMessageRecord[]>
  sendChatMessage(input: SendAiChatInput): Promise<SendAiChatResult>
  upsertDocumentRagChunks(input: UpsertDocumentRagChunksInput): Promise<DocumentRagStatus>
  getDocumentRagStatus(documentId: string): Promise<DocumentRagStatus>
  runAiSkill(input: RunAiSkillInput): Promise<RunAiSkillResult>
  listCustomAiSkills(): Promise<CustomAiSkillRecord[]>
  saveCustomAiSkill(input: SaveCustomAiSkillInput): Promise<CustomAiSkillRecord[]>
  deleteCustomAiSkill(id: string): Promise<CustomAiSkillRecord[]>
  onAiChatStream(listener: (event: AiChatStreamEvent) => void): () => void
  cancelAiChat(requestId?: string): Promise<void>
  clearChatMessages(sessionKey: string): Promise<void>
  exportSlideDeckPptx(deck: AcademicSlideDeck): Promise<ExportSlideDeckResult>
  listResearchBooks(): Promise<BookSummary[]>
  loadResearchBook(id: string): Promise<ResearchBook>
  saveResearchBook(book: ResearchBook): Promise<ResearchBook>
  deleteResearchBook(id: string, revision: number): Promise<void>
  exportResearchBook(id: string, revision: number, format: ResearchFormat): Promise<ExportMarkdownContentResult>
  exportMarkdownContent(suggestedName: string, markdown: string): Promise<ExportMarkdownContentResult>
  searchLiterature(input: SearchLiteratureInput): Promise<SearchLiteratureResult>
  importLiteraturePdf(input: ImportLiteraturePdfInput): Promise<ImportResult>
  openWebPdf(input: OpenWebPdfInput): Promise<OpenWebPdfResult>
  openWebFetchWindow(input: OpenWebFetchWindowInput): Promise<OpenWebFetchWindowResult>
  openWebTab(input: OpenWebTabInput): Promise<EmbeddedWebTabState>
  setWebTabBounds(input: SetWebTabBoundsInput): Promise<void>
  navigateWebTab(input: NavigateWebTabInput): Promise<void>
  closeWebTab(tabId: string): Promise<void>
  onWebTabEvent(listener: (event: EmbeddedWebTabEvent) => void): () => void
  listTemporaryDocuments(): Promise<DocumentRecord[]>
  promoteTemporaryDocument(input: PromoteTemporaryDocumentInput): Promise<DocumentRecord>
  clearTemporaryDocuments(): Promise<number>
  getWebPdfSettings(): Promise<WebPdfSettings>
  saveWebPdfSettings(input: SaveWebPdfSettingsInput): Promise<WebPdfSettings>
  clearWebFetchSession(): Promise<void>
  consumePendingProtocolOpen(): Promise<ProtocolOpenUrlEvent | null>
  onProtocolOpenUrl(listener: (event: ProtocolOpenUrlEvent) => void): () => void
  summarizeLiteratureAbstract(input: SummarizeLiteratureAbstractInput): Promise<SummarizeLiteratureAbstractResult>
  enrichCitationMetadata(input: EnrichCitationInput): Promise<EnrichCitationResult>
  exportFolderBibtex(input: ExportFolderBibtexInput): Promise<ExportFolderBibtexResult>
  openExternalUrl(url: string): Promise<void>
  listAnnotations(documentId: string): Promise<AnnotationRecord[]>
  createAnnotation(input: CreateAnnotationInput): Promise<AnnotationRecord>
  updateAnnotation(input: UpdateAnnotationInput): Promise<AnnotationRecord>
  deleteAnnotation(annotationId: string): Promise<void>
  exportAnnotationsMarkdown(documentId: string): Promise<ExportAnnotationsResult>
  exportBackup(includeResearch?: boolean): Promise<ExportBackupResult>
  importBackup(): Promise<ImportBackupResult>
  exportFolderPdfs(input: ExportFolderPdfsInput): Promise<ExportFolderPdfsResult>
  copyText(text: string): Promise<void>
  copyImageDataUrl(dataUrl: string): Promise<void>
  getResearchProfile(): Promise<ResearchProfile | null>
  saveResearchProfile(input: SaveResearchProfileInput): Promise<ResearchProfile>
  setWindowTheme(theme: ReadingTheme): Promise<void>
  getApplicationStorage(): Promise<ApplicationStorage>
  openApplicationStorage(): Promise<void>
  moveApplicationStorage(): Promise<boolean>
  confirmLibraryLoaded(): Promise<string | null>
  checkApplicationUpdate(): Promise<ApplicationUpdateStatus>
  applyApplicationUpdate(): Promise<'installing' | 'opened'>
  getQuickTranslateSettings(): Promise<QuickTranslateSettings>
  saveQuickTranslateSettings(input: SaveQuickTranslateSettingsInput): Promise<QuickTranslateSettings>
  quickTranslate(input: QuickTranslateRequest): Promise<QuickTranslateResult>
  cancelQuickTranslate(requestId?: string): Promise<void>
}
export const MAX_PDF_BYTES = 100 * 1024 * 1024

/** 检查文本是否包含 ASCII 控制字符（0x00-0x1F 或 0x7F）。 */
export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/** 格式化文件大小用于错误提示，接近 100 MiB 上限时保留精确字节差。 */
export function formatPdfByteSize(bytes: number): string {
  if (bytes > MAX_PDF_BYTES && bytes < MAX_PDF_BYTES + 1024 * 100) {
    return `100 MiB + ${bytes - MAX_PDF_BYTES} B`
  }
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

export const CHANNELS = {
  importPdf: 'document:import', importPdfBytes: 'document:import-bytes', listDocuments: 'document:list',
  readPdfBytes: 'document:read', updatePageCount: 'document:page-count',
  listTrash: 'document:trash', restoreDocument: 'document:restore', purgeDocument: 'document:purge',
  renameDocument: 'document:rename', updateDocumentMeta: 'document:update-meta', deleteDocument: 'document:delete',
  resetLibrary: 'library:reset',
  listFolders: 'folder:list', createFolder: 'folder:create', updateFolder: 'folder:update', deleteFolder: 'folder:delete',
  exportFolderPdfs: 'folder:export-pdfs',
  importFolder: 'folder:import-dir',
  getReaderState: 'reader:get', saveReaderState: 'reader:save', listReaderProgress: 'reader:list-progress',
  searchLibrary: 'library:search',
  getOriginalIndex: 'library:original-index',
  indexOriginalPages: 'library:index-pages',
  getTranslationSettings: 'translation:get-settings',
  saveTranslationSettings: 'translation:save-settings',
  getDocumentTranslationScope: 'translation:get-scope',
  detectLocalAiClients: 'translation:detect-local-clients',
  pickCliExecutable: 'translation:pick-cli-executable',
  testTranslationConnection: 'translation:test',
  getProviderBalance: 'translation:get-balance',
  getUsageSummary: 'translation:get-usage',
  saveUsagePreferences: 'translation:save-usage-prefs',
  resetUsageStats: 'translation:reset-usage',
  getPageTranslations: 'translation:get-page',
  listDocumentTranslations: 'translation:list-document',
  translatePage: 'translation:translate-page',
  listLibraryActivity: 'library:activity', translationHistory: 'translation:history',
  updateBlockTranslation: 'translation:update-block',
  exportTranslationDocument: 'translation:export-document',
  translationProgress: 'translation:progress',
  cancelTranslation: 'translation:cancel',
  clearDocumentTranslations: 'translation:clear-document',
  explainSelection: 'translation:explain',
  listChatMessages: 'ai-chat:list',
  sendChatMessage: 'ai-chat:send',
  upsertDocumentRagChunks: 'rag:upsert-chunks',
  getDocumentRagStatus: 'rag:get-status',
  runAiSkill: 'ai-chat:run-skill',
  listCustomAiSkills: 'ai-chat:list-custom-skills',
  saveCustomAiSkill: 'ai-chat:save-custom-skill',
  deleteCustomAiSkill: 'ai-chat:delete-custom-skill',
  aiChatStream: 'ai-chat:stream',
  cancelAiChat: 'ai-chat:cancel',
  clearChatMessages: 'ai-chat:clear',
  exportSlideDeckPptx: 'ai-chat:export-pptx',
  listResearchBooks: 'research:list', loadResearchBook: 'research:load', saveResearchBook: 'research:save',
  deleteResearchBook: 'research:delete', exportResearchBook: 'research:export',
  exportMarkdownContent: 'ai-chat:export-md',
  searchLiterature: 'literature:search',
  importLiteraturePdf: 'literature:import-pdf',
  openWebPdf: 'web-pdf:open',
  openWebFetchWindow: 'web-pdf:open-window',
  openWebTab: 'web-pdf:open-tab',
  setWebTabBounds: 'web-pdf:set-tab-bounds',
  navigateWebTab: 'web-pdf:navigate-tab',
  closeWebTab: 'web-pdf:close-tab',
  webTabEvent: 'web-pdf:tab-event',
  listTemporaryDocuments: 'document:list-temporary',
  promoteTemporaryDocument: 'document:promote-temporary',
  clearTemporaryDocuments: 'document:clear-temporary',
  getWebPdfSettings: 'web-pdf:get-settings',
  saveWebPdfSettings: 'web-pdf:save-settings',
  clearWebFetchSession: 'web-pdf:clear-session',
  consumePendingProtocolOpen: 'web-pdf:consume-pending-protocol',
  protocolOpenUrl: 'web-pdf:protocol-open',
  summarizeLiteratureAbstract: 'literature:summarize-abstract',
  enrichCitationMetadata: 'citation:enrich',
  exportFolderBibtex: 'citation:export-bib',
  openExternalUrl: 'system:open-external',
  listAnnotations: 'annotation:list',
  createAnnotation: 'annotation:create',
  updateAnnotation: 'annotation:update',
  deleteAnnotation: 'annotation:delete',
  exportAnnotationsMarkdown: 'annotation:export-md',
  exportBackup: 'backup:export',
  importBackup: 'backup:import',
  copyText: 'clipboard:write-text',
  copyImageDataUrl: 'clipboard:write-image',
  getResearchProfile: 'profile:get',
  saveResearchProfile: 'profile:save',
  setWindowTheme: 'window:set-theme',
  getApplicationStorage: 'application:get-storage',
  openApplicationStorage: 'application:open-storage',
  moveApplicationStorage: 'application:move-storage',
  confirmLibraryLoaded: 'application:library-loaded',
  checkApplicationUpdate: 'application:check-update',
  applyApplicationUpdate: 'application:apply-update',
  getQuickTranslateSettings: 'quick-translate:get-settings',
  saveQuickTranslateSettings: 'quick-translate:save-settings',
  quickTranslate: 'quick-translate:lookup',
  cancelQuickTranslate: 'quick-translate:cancel'
} as const
