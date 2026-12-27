import { randomUUID } from 'node:crypto'
import type {
  AcademicSlideDeck,
  AiMessageCitation,
  AiRecommendedPaperCandidate,
  CliPreset,
  DetectedLocalAiClient,
  DocumentPageTranslations,
  DocumentTranslationScope,
  ExplainSelectionInput,
  ExplainSelectionResult,
  GlossaryEntry,
  ProviderBalanceSnapshot,
  RecommendedRelatedPaper,
  RelatedPaperRecommendationPayload,
  RunAiSkillInput,
  RunAiSkillResult,
  SaveTranslationSettingsInput,
  SendAiChatInput,
  SendAiChatResult,
  TokenUsageDelta,
  TranslatePageInput,
  TranslatePageResult,
  TranslatedBlockRecord,
  TranslationBlockInput,
  TranslationProgressEvent,
  TranslationProviderType,
  TranslationSettings,
  TranslationTestResult,
  UpdateBlockTranslationInput,
  UsagePreferences,
  UsageStatsSummary
} from '../../shared/contracts'
import {
  formatRelatedPapersMessage,
  parseAiRelatedPaperCandidates,
  sanitizeHttpUrl
} from '../../shared/related-papers'
import {
  documentIdSchema,
  explainSelectionInputSchema,
  glossaryEntrySchema,
  pageNumberSchema,
  runAiSkillInputSchema,
  saveTranslationSettingsSchema,
  sendAiChatInputSchema,
  translatePageInputSchema,
  updateBlockTranslationInputSchema
} from '../../shared/schemas'
import { buildAcademicSkillPrompt } from './academic-skills'
import { DOC_SUMMARY_SETTING_PREFIX, type LibraryDatabase } from './database'
import { formatSlideDeckMarkdown, parseSlideDeckJson } from './pptx-builder'
import { RagService } from './rag-service'
import { readOpenAiStreamOrJsonWithUsage } from './openai-stream'
import { resolveEffectiveTranslationScope } from './research-profile'
import { detectProviderBillingKind, mergeTokenUsage, UsageService } from './usage-service'
import { TranslationPageError } from '../../shared/translation-failure'
import { detectLocalAiClients, resolveConfiguredCli } from './ai/cli-discovery'
import { invokeCli } from './ai/cli-runner'
import {
  type AcademicPromptContext,
  buildAcademicPrompt,
  buildExplainPrompt,
  chunkTranslationBlocks,
  languageLabel,
  sanitizePromptSnippet
} from './ai/translation-prompts'
import { hasAllExpectedFormulaPlaceholders, parseBatchTranslationOutput } from './ai/translation-output'
import { normalizeTranslationBaseUrl, TranslationCredentialStore, type SafeStorageAdapter } from './translation-credentials'
import { TranslationCliAuthorization, type CliAuthorizationAdapter } from './translation-cli-authorization'

export { detectLocalAiClients, isStaleWindowsAppxCodexPath, resolveCliExecutable } from './ai/cli-discovery'
export { extractCliErrorDetail } from './ai/cli-runner'
export { type AcademicPromptContext, buildAcademicPrompt, buildExplainPrompt } from './ai/translation-prompts'
export {
  hasAllExpectedFormulaPlaceholders,
  normalizeTranslatedBlockText,
  parseBatchTranslationOutput
} from './ai/translation-output'
export type { SafeStorageAdapter } from './translation-credentials'
export type { CliAuthorizationRequest, CliAuthorizationAdapter } from './translation-cli-authorization'

export interface TranslationServiceOptions {
  database: LibraryDatabase
  safeStorage?: SafeStorageAdapter
  fetchImpl?: typeof fetch
  env?: NodeJS.ProcessEnv
  authorizeCli?: CliAuthorizationAdapter
}

interface StoredTranslationConfig {
  provider: TranslationSettings['provider']
  targetLanguage: string
  glossary: GlossaryEntry[]
  openai: {
    baseUrl: string
    model: string
    embeddingModel: string
  }
  cli: {
    preset: CliPreset
    command: string
    model: string
    extraArgs: string[]
    timeoutSec: number
  }
}

const SETTINGS_KEY = 'translation.config.v1'

const DEFAULT_CONFIG: StoredTranslationConfig = {
  provider: 'openai-compatible',
  targetLanguage: 'zh-CN',
  glossary: [],
  openai: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    embeddingModel: ''
  },
  cli: {
    preset: 'codex',
    command: 'codex',
    model: '',
    extraArgs: [],
    timeoutSec: 120
  }
}

function maskApiKey(rawKey: string | null): string | null {
  if (!rawKey) return null
  if (rawKey.length <= 8) return '已安全保存'
  return `${rawKey.slice(0, 4)}***${rawKey.slice(-4)}`
}

function normalizeBaseUrl(baseUrl: string): string {
  return normalizeTranslationBaseUrl(baseUrl)
}

function formatOpenAiHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host || baseUrl
  } catch {
    return baseUrl
  }
}

function formatTestedEngineMeta(
  config: StoredTranslationConfig,
  resolvedCommand?: string
): {
  testedProvider: TranslationProviderType
  testedLabel: string
  testedTarget: string
} {
  if (config.provider === 'openai-compatible') {
    return {
      testedProvider: 'openai-compatible',
      testedLabel: config.openai.model,
      testedTarget: formatOpenAiHost(config.openai.baseUrl)
    }
  }
  const cliBaseName =
    config.cli.preset === 'codex'
      ? 'Codex CLI'
      : config.cli.preset === 'gemini'
        ? 'Gemini CLI'
        : '自定义 CLI'
  return {
    testedProvider: 'cli',
    testedLabel: config.cli.model ? `${cliBaseName} · ${config.cli.model}` : cliBaseName,
    testedTarget: resolvedCommand ?? config.cli.command
  }
}

function buildStoredConfigFromInput(
  validated: SaveTranslationSettingsInput,
  fallbackGlossary: GlossaryEntry[],
  fallbackEmbeddingModel = ''
): StoredTranslationConfig {
  return {
    provider: validated.provider,
    targetLanguage: validated.targetLanguage,
    glossary: validated.glossary ?? fallbackGlossary,
    openai: {
      baseUrl: normalizeBaseUrl(validated.openai.baseUrl),
      model: validated.openai.model,
      embeddingModel:
        validated.openai.embeddingModel !== undefined
          ? validated.openai.embeddingModel.trim()
          : fallbackEmbeddingModel
    },
    cli: {
      preset: validated.cli.preset,
      command: validated.cli.command,
      model: validated.cli.model,
      extraArgs: validated.cli.extraArgs,
      timeoutSec: validated.cli.timeoutSec
    }
  }
}

function providerSignatureFor(config: StoredTranslationConfig, scopeFingerprint?: string): string {
  const base =
    config.provider === 'openai-compatible'
      ? `openai:${normalizeBaseUrl(config.openai.baseUrl)}|${config.openai.model}|${config.targetLanguage}`
      : `cli:${config.cli.preset}|${config.cli.command}|${config.cli.model}|${config.targetLanguage}`
  return scopeFingerprint ? `${base}|scope:${scopeFingerprint}` : base
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /已取消|aborted/i.test(error.message))
}

export class TranslationService {
  private readonly database: LibraryDatabase
  private readonly credentials: TranslationCredentialStore
  private readonly cliAuthorization: TranslationCliAuthorization
  private readonly fetchImpl: typeof fetch
  private readonly env: NodeJS.ProcessEnv
  private readonly usageService: UsageService
  private readonly ragService: RagService
  private readonly activeTasks = new Map<
    string,
    {
      documentId?: string
      sessionKey?: string
      requestId?: string
      kind?: 'translate' | 'chat' | 'test'
      abort: () => void
    }
  >()

  constructor(options: TranslationServiceOptions) {
    this.database = options.database
    this.credentials = new TranslationCredentialStore(options.database, options.safeStorage)
    this.cliAuthorization = new TranslationCliAuthorization(options.database, options.authorizeCli)
    this.fetchImpl = options.fetchImpl ?? fetch
    this.env = options.env ?? process.env
    this.usageService = new UsageService({
      database: this.database,
      // 余额请求也不得借 HTTP 重定向把绑定地址的凭据送到其他路径/主机。
      fetchImpl: (input, init) => this.fetchImpl(input, { ...init, redirect: 'error' })
    })
    this.ragService = new RagService({
      database: this.database,
      fetchImpl: this.fetchImpl,
      usageService: this.usageService
    })
  }

  private readStoredConfig(): StoredTranslationConfig {
    const raw = this.database.getSetting(SETTINGS_KEY)
    if (!raw) return structuredClone(DEFAULT_CONFIG)
    try {
      const parsed = JSON.parse(raw) as Partial<StoredTranslationConfig>
      const glossary: GlossaryEntry[] = []
      if (Array.isArray(parsed.glossary)) {
        for (const item of parsed.glossary) {
          const check = glossaryEntrySchema.safeParse(item)
          if (check.success) glossary.push(check.data)
          if (glossary.length >= 200) break
        }
      }
      return {
        provider: parsed.provider === 'cli' ? 'cli' : 'openai-compatible',
        targetLanguage: typeof parsed.targetLanguage === 'string' && parsed.targetLanguage.trim()
          ? parsed.targetLanguage
          : DEFAULT_CONFIG.targetLanguage,
        glossary,
        openai: {
          baseUrl: typeof parsed.openai?.baseUrl === 'string' && parsed.openai.baseUrl.trim()
            ? parsed.openai.baseUrl
            : DEFAULT_CONFIG.openai.baseUrl,
          model: typeof parsed.openai?.model === 'string' && parsed.openai.model.trim()
            ? parsed.openai.model
            : DEFAULT_CONFIG.openai.model,
          embeddingModel: typeof parsed.openai?.embeddingModel === 'string'
            ? parsed.openai.embeddingModel.trim()
            : DEFAULT_CONFIG.openai.embeddingModel
        },
        cli: {
          preset: parsed.cli?.preset && ['codex', 'gemini', 'custom'].includes(parsed.cli.preset)
            ? parsed.cli.preset
            : DEFAULT_CONFIG.cli.preset,
          command: typeof parsed.cli?.command === 'string' && parsed.cli.command.trim()
            ? parsed.cli.command
            : DEFAULT_CONFIG.cli.command,
          model: typeof parsed.cli?.model === 'string' ? parsed.cli.model : DEFAULT_CONFIG.cli.model,
          extraArgs: Array.isArray(parsed.cli?.extraArgs)
            ? parsed.cli.extraArgs.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : [],
          timeoutSec: typeof parsed.cli?.timeoutSec === 'number' && parsed.cli.timeoutSec >= 10 && parsed.cli.timeoutSec <= 300
            ? Math.trunc(parsed.cli.timeoutSec)
            : DEFAULT_CONFIG.cli.timeoutSec
        }
      }
    } catch {
      return structuredClone(DEFAULT_CONFIG)
    }
  }

  private readApiKey(baseUrl = this.readStoredConfig().openai.baseUrl): string | null {
    return this.credentials.read(baseUrl)
  }

  getSettings(): TranslationSettings {
    const config = this.readStoredConfig()
    const apiKey = this.readApiKey()
    return {
      provider: config.provider,
      targetLanguage: config.targetLanguage,
      glossary: config.glossary,
      openai: {
        baseUrl: config.openai.baseUrl,
        model: config.openai.model,
        ...(config.openai.embeddingModel ? { embeddingModel: config.openai.embeddingModel } : {}),
        encryptionAvailable: this.credentials.encryptionAvailable(),
        hasApiKey: Boolean(apiKey),
        apiKeyPreview: maskApiKey(apiKey)
      },
      cli: {
        preset: config.cli.preset,
        command: config.cli.command,
        model: config.cli.model,
        extraArgs: config.cli.extraArgs,
        timeoutSec: config.cli.timeoutSec,
        authorized: this.cliAuthorization.hasConfiguredAuthorization(config.cli)
      }
    }
  }

  saveSettings(input: SaveTranslationSettingsInput): TranslationSettings {
    const validated = saveTranslationSettingsSchema.parse(input)
    const previous = this.readStoredConfig()
    const config = buildStoredConfigFromInput(validated, previous.glossary, previous.openai.embeddingModel)
    if (validated.openai.apiKey !== undefined) {
      this.credentials.write(config.openai.baseUrl, validated.openai.apiKey)
    }
    this.database.setSetting(SETTINGS_KEY, JSON.stringify(config))
    this.cancelPageTranslations()
    return this.getSettings()
  }

  async authorizeCliSettings(input: SaveTranslationSettingsInput): Promise<{ authorized: boolean; resolvedCommand: string }> {
    const validated = saveTranslationSettingsSchema.parse(input)
    if (validated.provider !== 'cli') return { authorized: false, resolvedCommand: '' }
    const resolved = await resolveConfiguredCli(validated.cli, this.env)
    if (!resolved) throw new Error('未找到所选本机 CLI 程序，请在翻译设置中选择可执行文件。')
    return { authorized: await this.cliAuthorization.approve(validated.cli, resolved), resolvedCommand: resolved }
  }

  getPageTranslations(documentId: string, pageNumber: number): TranslatedBlockRecord[] {
    const id = documentIdSchema.parse(documentId)
    const page = pageNumberSchema.parse(pageNumber)
    const config = this.readStoredConfig()
    return this.database.getPageTranslations(id, page, config.targetLanguage)
  }

  currentLanguage(): string {
    return this.readStoredConfig().targetLanguage
  }

  listDocumentTranslations(documentId: string): DocumentPageTranslations[] {
    const id = documentIdSchema.parse(documentId)
    const config = this.readStoredConfig()
    return this.database.listDocumentTranslations(id, config.targetLanguage)
  }

  updateBlockTranslation(input: UpdateBlockTranslationInput): TranslatedBlockRecord {
    const validated = updateBlockTranslationInputSchema.parse(input)
    const config = this.readStoredConfig()
    const previous = this.database.getPageTranslations(validated.documentId, validated.pageNumber, config.targetLanguage)
      .find(row => row.blockId === validated.blockId)
    if ((validated.expectedUpdatedAt === null && previous && previous.sourceHash === validated.sourceHash) ||
      (validated.expectedLanguage && validated.expectedLanguage !== config.targetLanguage) ||
      (validated.expectedUpdatedAt && (previous?.updatedAt !== validated.expectedUpdatedAt || previous.sourceHash !== validated.sourceHash))) {
      throw new Error('译文或目标语言已改变，请重新打开校对窗口。')
    }
    if (previous && previous.sourceHash === validated.sourceHash &&
        !hasAllExpectedFormulaPlaceholders(previous.translatedText, validated.translatedText)) {
      throw new Error('请保留所有公式占位符。')
    }
    const locked = validated.locked ?? (previous?.providerSignature === 'manual-locked')
    this.database.upsertPageTranslations(
      validated.documentId,
      validated.pageNumber,
      config.targetLanguage,
      locked ? 'manual-locked' : 'manual-edit',
      [
        {
          blockId: validated.blockId,
          sourceHash: validated.sourceHash,
          translatedText: validated.translatedText
        }
      ]
    )
    const rows = this.database.getPageTranslations(
      validated.documentId,
      validated.pageNumber,
      config.targetLanguage
    )
    const matched = rows.find(row => row.blockId === validated.blockId)
    if (!matched) {
      throw new Error('保存手动修改的译文失败，请重试。')
    }
    return matched
  }

  clearDocumentTranslations(documentId: string): void {
    const id = documentIdSchema.parse(documentId)
    this.cancelPageTranslations(id)
    this.database.clearDocumentTranslations(id)
  }

  /** 用户停止翻译或清缓存时保留同一文献的对话、划句解释和学术技能。 */
  cancelPageTranslations(documentId?: string): void {
    this.cancelDocumentTasks(documentId, 'translate')
  }

  cancel(documentId?: string): void {
    this.cancelDocumentTasks(documentId, 'all')
  }

  private cancelDocumentTasks(documentId: string | undefined, scope: 'translate' | 'all'): void {
    for (const [taskId, task] of this.activeTasks.entries()) {
      if (scope === 'translate' && task.kind !== 'translate') continue
      if (!documentId || task.documentId === documentId || task.sessionKey === `doc:${documentId}`) {
        this.activeTasks.delete(taskId)
        task.abort()
      }
    }
  }

  cancelAiTask(requestId?: string): void {
    for (const [taskId, task] of this.activeTasks.entries()) {
      if (requestId) {
        if (task.requestId === requestId || taskId === requestId) {
          this.activeTasks.delete(taskId)
          task.abort()
        }
      } else if (task.kind === 'chat' || task.kind === 'test') {
        this.activeTasks.delete(taskId)
        task.abort()
      }
    }
  }

  cancelAll(): void {
    this.cancel(undefined)
  }

  getUsageSummary(): UsageStatsSummary {
    return this.usageService.getSummary()
  }

  saveUsagePreferences(input: UsagePreferences): UsageStatsSummary {
    return this.usageService.savePreferences(input)
  }

  resetUsageStats(scope?: 'today' | 'all'): UsageStatsSummary {
    return this.usageService.resetStats(scope)
  }

  async getProviderBalance(draft?: SaveTranslationSettingsInput): Promise<ProviderBalanceSnapshot> {
    const storedConfig = this.readStoredConfig()
    let config = storedConfig
    let apiKey = this.readApiKey()
    if (draft !== undefined) {
      const validated = saveTranslationSettingsSchema.parse(draft)
      config = buildStoredConfigFromInput(validated, storedConfig.glossary)
      apiKey = validated.openai.apiKey !== undefined
        ? validated.openai.apiKey.trim() || null
        : this.readApiKey(config.openai.baseUrl)
    }
    return this.usageService.fetchProviderBalance({
      provider: config.provider,
      baseUrl: config.openai.baseUrl,
      model: config.openai.model,
      cliPreset: config.cli.preset,
      cliModel: config.cli.model,
      apiKey
    })
  }

  private async invokeOpenAiCompatible(
    config: StoredTranslationConfig,
    apiKey: string | null,
    prompt: string,
    signal: AbortSignal,
    timeoutMs: number,
    systemPrompt = 'You are a precise academic translator. Reply with strict JSON only.',
    chatMessages?: ReadonlyArray<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    onDelta?: (delta: string, fullText: string) => void
  ): Promise<{ output: string; usage?: TokenUsageDelta }> {
    // 检索可能刚因取消而降级返回，已触发的 abort 事件不会再次派发。
    signal.throwIfAborted()
    const endpoint = `${normalizeBaseUrl(config.openai.baseUrl)}/chat/completions`
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    const controller = new AbortController()
    const onParentAbort = (): void => controller.abort()
    signal.addEventListener('abort', onParentAbort, { once: true })
    const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), timeoutMs)

    try {
      const messages = chatMessages && chatMessages.length > 0
        ? [...chatMessages]
        : [
            { role: 'system' as const, content: systemPrompt },
            { role: 'user' as const, content: prompt }
          ]
      const sendRequest = async (includeStreamUsageOption: boolean): Promise<Response> =>
        this.fetchImpl(endpoint, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: controller.signal,
          body: JSON.stringify({
            model: config.openai.model,
            temperature: 0.2,
            ...(onDelta
              ? includeStreamUsageOption
                ? { stream: true, stream_options: { include_usage: true } }
                : { stream: true }
              : {}),
            messages
          })
        })

      let response = await sendRequest(Boolean(onDelta))
      if (!response.ok && onDelta && (response.status === 400 || response.status === 422)) {
        await response.body?.cancel().catch(() => {})
        response = await sendRequest(false)
      }

      if (!response.ok) {
        let hint = ''
        try {
          const errText = await response.text()
          if (errText) hint = `：${errText.slice(0, 180)}`
        } catch {
          // ignore read error
        }
        if (response.status === 401 || response.status === 403) {
          throw new Error(`翻译接口鉴权失败（HTTP ${response.status}），请检查 API Key${hint}`)
        }
        if (response.status === 402) {
          throw new Error(`翻译接口账户余额不足（HTTP 402），请先充值后再试${hint}`)
        }
        if (response.status === 404) {
          throw new Error(`未找到翻译接口端点（HTTP 404），请确认 Base URL 是否包含 /v1${hint}`)
        }
        if (response.status === 429) {
          throw new Error(`翻译接口请求过于频繁或额度不足（HTTP 429）${hint}`)
        }
        throw new Error(`翻译接口返回异常（HTTP ${response.status}）${hint}`)
      }

      controller.signal.throwIfAborted()
      const { text, usage } = await readOpenAiStreamOrJsonWithUsage(response, onDelta && ((...args) => {
        if (!controller.signal.aborted) onDelta(...args)
      }))
      controller.signal.throwIfAborted()
      return { output: text, usage }
    } catch (error: unknown) {
      if (signal.aborted) {
        throw new Error('翻译任务已取消。')
      }
      if (controller.signal.aborted) {
        throw new Error(`翻译请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）。`)
      }
      if (error instanceof Error) throw error
      throw new Error(String(error))
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onParentAbort)
    }
  }

  async detectLocalAiClients(): Promise<DetectedLocalAiClient[]> {
    return detectLocalAiClients(this.env, { probeVersion: false })
  }

  private async runModelPrompt(
    config: StoredTranslationConfig,
    apiKey: string | null,
    prompt: string,
    signal: AbortSignal,
    timeoutMs = 90000,
    systemPrompt?: string,
    onDelta?: (delta: string, fullText: string) => void
  ): Promise<{ output: string; resolvedCommand?: string; usage?: TokenUsageDelta }> {
    if (config.provider === 'openai-compatible') {
      return await this.invokeOpenAiCompatible(
        config,
        apiKey,
        prompt,
        signal,
        timeoutMs,
        systemPrompt,
        undefined,
        onDelta
      )
    }
    return invokeCli(config.cli, prompt, signal, this.env, this.cliAuthorization)
  }

  async explainSelection(input: ExplainSelectionInput): Promise<ExplainSelectionResult> {
    const validated = explainSelectionInputSchema.parse(input)
    const config = this.readStoredConfig()
    const apiKey = this.readApiKey()
    const taskId = randomUUID()
    const controller = new AbortController()
    this.activeTasks.set(taskId, {
      documentId: validated.documentId,
      abort: () => controller.abort()
    })
    const started = Date.now()
    const scope = resolveEffectiveTranslationScope(this.database, validated.documentId, config.glossary)
    const docRecord = this.database.getDocument(validated.documentId)
    const docTitle = docRecord?.displayTitle || docRecord?.originalFilename || '当前文献'
    const explainContexts = [
      {
        documentId: validated.documentId,
        title: docTitle,
        pageNumber: validated.pageNumber,
        ...(validated.contextText ? { excerpt: validated.contextText } : {})
      }
    ]
    const useRagForExplain = validated.mode !== 'translate'
    const embeddingConfig =
      useRagForExplain && config.provider === 'openai-compatible' && config.openai.embeddingModel.trim()
        ? {
            baseUrl: config.openai.baseUrl,
            apiKey,
            model: config.openai.embeddingModel,
            signal: controller.signal
          }
        : undefined
    const candidateEvidences: AiMessageCitation[] = useRagForExplain
      ? await this.ragService.retrieveEvidence({
          contexts: explainContexts,
          query: validated.selectedText,
          quoteText: validated.selectedText,
          mode: 'explain',
          targetLanguage: config.targetLanguage,
          ...(embeddingConfig ? { embeddingConfig } : {})
        })
      : []

    const targetLangLabel = languageLabel(config.targetLanguage)
    const ragPromptOptions =
      useRagForExplain && candidateEvidences.length > 0
        ? {
            evidenceBlock: this.ragService.formatEvidencePromptBlock(candidateEvidences),
            citationPrompt: this.ragService.buildGroundedPromptInstructions(true, targetLangLabel)
          }
        : undefined
    const prompt = buildExplainPrompt(
      validated,
      config.targetLanguage,
      scope.glossary,
      scope.researchContext,
      ragPromptOptions
    )

    try {
      const { output, usage } = await this.runModelPrompt(
        config,
        apiKey,
        prompt,
        controller.signal,
        config.provider === 'openai-compatible' ? 60000 : config.cli.timeoutSec * 1000,
        `You are a rigorous academic paper reading assistant. Unless the user explicitly requests another language, reply strictly in ${targetLangLabel} while keeping proper nouns, system/model/algorithm/protocol names, technical acronyms, variable identifiers, and mathematical symbols in their original form. Reply concisely in clear prose.`
      )
      if (usage || config.provider === 'openai-compatible') {
        this.usageService.recordUsage({
          usage,
          apiRequests: config.provider === 'openai-compatible' ? 1 : 0
        })
      }
      const answer = output.trim()
      const finalCitations = useRagForExplain
        ? this.ragService.resolveFinalCitations({
            answerText: answer,
            candidateEvidences,
            contexts: explainContexts,
            targetLanguage: config.targetLanguage
          })
        : []
      return {
        mode: validated.mode,
        answer,
        latencyMs: Math.max(1, Date.now() - started),
        ...(usage ? { usage } : {}),
        ...(finalCitations.length > 0 ? { citations: finalCitations } : {})
      }
    } catch (error: unknown) {
      if (isAbortError(error)) {
        throw new Error('解释请求已取消。')
      }
      throw error
    } finally {
      this.activeTasks.delete(taskId)
    }
  }

  async chat(
    input: SendAiChatInput,
    onStream?: (delta: string, fullText: string, citations?: AiMessageCitation[]) => void
  ): Promise<SendAiChatResult> {
    const validated = sendAiChatInputSchema.parse(input)
    const config = this.readStoredConfig()
    const apiKey = this.readApiKey()
    const history = this.database.listChatMessages(validated.sessionKey).slice(-10)
    const primaryContext = validated.contexts[0]
    const scope = primaryContext
      ? resolveEffectiveTranslationScope(this.database, primaryContext.documentId, config.glossary)
      : { glossary: config.glossary, researchContext: '' }

    const taskId = validated.requestId ?? randomUUID()
    const controller = new AbortController()
    this.activeTasks.set(taskId, {
      documentId: primaryContext?.documentId,
      sessionKey: validated.sessionKey,
      requestId: taskId,
      kind: 'chat',
      abort: () => controller.abort()
    })
    const started = Date.now()

    const embeddingConfig =
      validated.scope !== 'free' &&
      validated.contexts.length > 0 &&
      config.provider === 'openai-compatible' &&
      config.openai.embeddingModel.trim()
        ? {
            baseUrl: config.openai.baseUrl,
            apiKey,
            model: config.openai.embeddingModel,
            signal: controller.signal
          }
        : undefined
    const candidateEvidences: AiMessageCitation[] =
      validated.scope !== 'free' && validated.contexts.length > 0
        ? await this.ragService.retrieveEvidence({
            contexts: validated.contexts,
            query: validated.question,
            quoteText: validated.quoteText,
            mode: 'chat',
            targetLanguage: config.targetLanguage,
            ...(embeddingConfig ? { embeddingConfig } : {})
          })
        : []

    const targetLangLabel = languageLabel(config.targetLanguage)
    const systemParts: string[] = [
      `You are Foliopair's academic research assistant. Unless the user explicitly specifies another language in their question, write the ENTIRE reply—including translated quotes from the paper—strictly in ${targetLangLabel}. Keep proper nouns, system/model/algorithm/protocol names, technical acronyms (e.g., RDMA, FAA, SQL, DRAM), code/variable identifiers, and mathematical symbols in their original form.`,
      candidateEvidences.length > 0
        ? 'Be accurate, concise, and explicitly distinguish cited paper observations from general inference.'
        : 'Be accurate, concise, and explicitly distinguish cited paper observations from general inference. When referencing specific findings or sections from the provided pages, include page markers like P.3 when known.'
    ]
    if (candidateEvidences.length > 0) {
      systemParts.push(
        this.ragService.buildGroundedPromptInstructions(Boolean(validated.quoteText?.trim()), targetLangLabel)
      )
    }
    if (scope.researchContext.trim()) {
      systemParts.push(`Research domain context: ${scope.researchContext.trim()}`)
    }
    if (scope.glossary.length > 0) {
      systemParts.push(
        `Domain terminology glossary:\n${scope.glossary
          .slice(0, 40)
          .map(item => `- ${item.source} => ${item.target}`)
          .join('\n')}`
      )
    }

    const contextSections = validated.contexts.map((ctx, index) => {
      const label = ctx.paneLabel ? `[${ctx.paneLabel}] ` : validated.contexts.length > 1 ? `[文献 ${index + 1}] ` : ''
      const pagePart = ctx.pageNumber ? ` (P.${ctx.pageNumber})` : ''
      const bodyPart =
        candidateEvidences.length === 0 && ctx.excerpt?.trim() ? `\nExcerpt:\n${ctx.excerpt.trim()}` : ''
      return `${label}${ctx.title}${pagePart}${bodyPart}`
    })

    const userSections: string[] = []
    if (contextSections.length > 0) {
      userSections.push(`Active paper context:\n${contextSections.join('\n\n')}`)
    }
    if (candidateEvidences.length > 0) {
      userSections.push(
        `Retrieved grounded source passages:\n${this.ragService.formatEvidencePromptBlock(candidateEvidences)}`
      )
    }
    if (validated.quoteText?.trim()) {
      userSections.push(`Highlighted selection:\n"${validated.quoteText.trim()}"`)
    }
    userSections.push(`Question:\n${validated.question}`)
    const composedUserTurn = userSections.join('\n\n')

    const contextSummary = validated.contexts
      .map(ctx => `${ctx.paneLabel ? `${ctx.paneLabel}:` : ''}${ctx.title}${ctx.pageNumber ? `#P.${ctx.pageNumber}` : ''}`)
      .join(' · ')
      .slice(0, 240)

    try {
      let answerText = ''
      let chatUsage: TokenUsageDelta | undefined
      const timeoutMs = config.provider === 'openai-compatible' ? 60000 : config.cli.timeoutSec * 1000
      const forwardStream = onStream
        ? (delta: string, fullText: string) =>
            onStream(delta, fullText, candidateEvidences.length > 0 ? candidateEvidences : undefined)
        : undefined
      if (config.provider === 'openai-compatible') {
        const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
          { role: 'system', content: systemParts.join('\n\n') },
          ...history.map(item => ({ role: item.role, content: item.content })),
          { role: 'user', content: composedUserTurn }
        ]
        const res = await this.invokeOpenAiCompatible(
          config,
          apiKey,
          composedUserTurn,
          controller.signal,
          timeoutMs,
          undefined,
          messages,
          forwardStream
        )
        answerText = res.output
        chatUsage = res.usage
      } else {
        const historyBlock =
          history.length > 0
            ? `Recent conversation:\n${history
                .map(item => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content}`)
                .join('\n\n')}\n\n`
            : ''
        const cliPrompt = `${systemParts.join('\n\n')}\n\n${historyBlock}${composedUserTurn}`
        const res = await invokeCli(config.cli, cliPrompt, controller.signal, this.env, this.cliAuthorization)
        answerText = res.output
      }

      controller.signal.throwIfAborted()
      if (chatUsage || config.provider === 'openai-compatible') {
        this.usageService.recordUsage({
          usage: chatUsage,
          apiRequests: config.provider === 'openai-compatible' ? 1 : 0
        })
      }

      const trimmedAnswer = answerText.trim()
      const finalCitations =
        validated.scope !== 'free'
          ? this.ragService.resolveFinalCitations({
              answerText: trimmedAnswer,
              candidateEvidences,
              contexts: validated.contexts,
              targetLanguage: config.targetLanguage
            })
          : []

      const now = Date.now()
      const userMessage = this.database.appendChatMessage({
        sessionKey: validated.sessionKey,
        role: 'user',
        content: validated.question,
        quoteText: validated.quoteText ?? '',
        contextSummary,
        createdAt: new Date(now).toISOString()
      })
      const assistantMessage = this.database.appendChatMessage({
        sessionKey: validated.sessionKey,
        role: 'assistant',
        content: trimmedAnswer,
        quoteText: '',
        contextSummary,
        ...(finalCitations.length > 0 ? { citations: finalCitations } : {}),
        createdAt: new Date(now + 1).toISOString()
      })
      return {
        userMessage,
        assistantMessage,
        latencyMs: Math.max(1, Date.now() - started),
        ...(chatUsage ? { usage: chatUsage } : {})
      }
    } catch (error: unknown) {
      if (isAbortError(error)) {
        throw new Error('AI 对话请求已取消。')
      }
      throw error
    } finally {
      this.activeTasks.delete(taskId)
    }
  }

  hasConfiguredAiEngine(): boolean {
    const config = this.readStoredConfig()
    if (config.provider === 'openai-compatible') {
      return Boolean(this.readApiKey())
    }
    return this.cliAuthorization.hasConfiguredAuthorization(config.cli)
  }

  async completeAcademicTask(options: {
    systemPrompt: string
    userPrompt: string
    timeoutMs?: number
  }): Promise<string> {
    const config = this.readStoredConfig()
    const apiKey = this.readApiKey()
    if (config.provider === 'openai-compatible' && !apiKey) {
      throw new Error('尚未配置 API Key。')
    }
    const taskId = randomUUID()
    const controller = new AbortController()
    this.activeTasks.set(taskId, { abort: () => controller.abort() })
    const timeoutMs =
      options.timeoutMs ?? (config.provider === 'openai-compatible' ? 45_000 : config.cli.timeoutSec * 1000)
    try {
      const { output, usage } = await this.runModelPrompt(
        config,
        apiKey,
        options.userPrompt,
        controller.signal,
        timeoutMs,
        options.systemPrompt
      )
      if (usage || config.provider === 'openai-compatible') {
        this.usageService.recordUsage({
          usage,
          apiRequests: config.provider === 'openai-compatible' ? 1 : 0
        })
      }
      return output.trim()
    } finally {
      this.activeTasks.delete(taskId)
    }
  }

  async runAcademicSkill(
    input: RunAiSkillInput,
    onStream?: (delta: string, fullText: string, citations?: AiMessageCitation[]) => void,
    options?: {
      verifyRelatedPapers?: (candidates: readonly AiRecommendedPaperCandidate[]) => Promise<RecommendedRelatedPaper[]>
    }
  ): Promise<RunAiSkillResult> {
    const validated = runAiSkillInputSchema.parse(input)
    const config = this.readStoredConfig()
    const apiKey = this.readApiKey()
    const primaryContext = validated.contexts[0]
    const scope = primaryContext
      ? resolveEffectiveTranslationScope(this.database, primaryContext.documentId, config.glossary)
      : { glossary: config.glossary, researchContext: '' }

    const glossaryText =
      scope.glossary.length > 0
        ? scope.glossary
            .slice(0, 40)
            .map(item => `- ${item.source} => ${item.target}`)
            .join('\n')
        : ''

    const taskId = validated.requestId ?? randomUUID()
    const controller = new AbortController()
    this.activeTasks.set(taskId, {
      documentId: primaryContext?.documentId,
      sessionKey: validated.sessionKey,
      requestId: taskId,
      kind: 'chat',
      abort: () => controller.abort()
    })
    const started = Date.now()

    const useRagForSkill =
      validated.scope !== 'free' &&
      validated.contexts.length > 0 &&
      validated.skill !== 'ppt-deck' &&
      validated.skill !== 'related-papers'

    const embeddingConfig =
      useRagForSkill && config.provider === 'openai-compatible' && config.openai.embeddingModel.trim()
        ? {
            baseUrl: config.openai.baseUrl,
            apiKey,
            model: config.openai.embeddingModel,
            signal: controller.signal
          }
        : undefined
    const candidateEvidences: AiMessageCitation[] = useRagForSkill
      ? await this.ragService.retrieveEvidence({
          contexts: validated.contexts,
          query: validated.customInstruction || validated.customPrompt || validated.skill,
          mode: 'skill',
          skillId: validated.skill,
          targetLanguage: config.targetLanguage,
          ...(embeddingConfig ? { embeddingConfig } : {})
        })
      : []

    const targetLangLabel = languageLabel(config.targetLanguage)
    const promptSpec = buildAcademicSkillPrompt({
      skill: validated.skill,
      targetLanguage: targetLangLabel,
      researchContext: scope.researchContext,
      glossaryText,
      customInstruction: validated.customInstruction,
      customSkillName: validated.customSkillName,
      customPrompt: validated.customPrompt,
      contexts: validated.contexts,
      ...(useRagForSkill && candidateEvidences.length > 0
        ? {
            ragEvidenceBlock: this.ragService.formatEvidencePromptBlock(candidateEvidences),
            ragCitationPrompt: this.ragService.buildGroundedPromptInstructions(false, targetLangLabel)
          }
        : {})
    })

    const contextSummary =
      validated.contexts.length > 0
        ? validated.contexts
            .map(ctx => `${ctx.paneLabel ? `${ctx.paneLabel}:` : ''}${ctx.title}`)
            .join(' · ')
            .slice(0, 240)
        : promptSpec.displayTitle

    try {
      const timeoutMs = config.provider === 'openai-compatible' ? 90_000 : config.cli.timeoutSec * 1000
      const streamCb =
        validated.skill === 'ppt-deck' || validated.skill === 'related-papers'
          ? undefined
          : onStream
            ? (delta: string, fullText: string) =>
                onStream(delta, fullText, candidateEvidences.length > 0 ? candidateEvidences : undefined)
            : undefined
      const { output, usage } = await this.runModelPrompt(
        config,
        apiKey,
        promptSpec.userPrompt,
        controller.signal,
        timeoutMs,
        promptSpec.systemPrompt,
        streamCb
      )
      controller.signal.throwIfAborted()
      if (usage || config.provider === 'openai-compatible') {
        this.usageService.recordUsage({
          usage,
          apiRequests: config.provider === 'openai-compatible' ? 1 : 0
        })
      }

      let slideDeck: AcademicSlideDeck | undefined
      let relatedPapers: RelatedPaperRecommendationPayload | undefined
      let assistantText = output.trim()
      if (validated.skill === 'ppt-deck') {
        const fallbackTitle = primaryContext?.title || '论文汇报幻灯片'
        slideDeck = parseSlideDeckJson(assistantText, fallbackTitle)
        assistantText = formatSlideDeckMarkdown(slideDeck)
      } else if (validated.skill === 'related-papers') {
        const { topicSummary, candidates } = parseAiRelatedPaperCandidates(assistantText)
        const fallbackPapers: RecommendedRelatedPaper[] = candidates.map((cand, idx) => ({
          id: `ai-rec-${idx + 1}`,
          title: cand.title,
          authors: cand.authors,
          year: cand.year,
          venue: cand.venue,
          doi: cand.doi,
          arxivId: cand.arxivId,
          reason: cand.reason,
          verificationStatus: 'unverified',
          verificationNote: '未接入后台学术核验服务，请手动确认标题与链接',
          pdfUrl: null,
          landingUrl: sanitizeHttpUrl(cand.url) ?? (cand.doi ? sanitizeHttpUrl(`https://doi.org/${cand.doi}`) : null),
          citationCount: null,
          source: 'ai-only'
        }))
        const verifiedPapers =
          candidates.length === 0
            ? []
            : options?.verifyRelatedPapers
              ? await options.verifyRelatedPapers(candidates).catch(() => fallbackPapers)
              : fallbackPapers
        relatedPapers = {
          topicSummary,
          papers: verifiedPapers
        }
        assistantText = formatRelatedPapersMessage(relatedPapers)
      }

      controller.signal.throwIfAborted()
      const verifiedRelatedCount = relatedPapers
        ? relatedPapers.papers.filter(item => item.verificationStatus !== 'unverified').length
        : 0

      const finalCitations = useRagForSkill
        ? this.ragService.resolveFinalCitations({
            answerText: assistantText,
            candidateEvidences,
            contexts: validated.contexts,
            targetLanguage: config.targetLanguage
          })
        : []

      const now = Date.now()
      const userMessage = this.database.appendChatMessage({
        sessionKey: validated.sessionKey,
        role: 'user',
        content: promptSpec.userLabel,
        quoteText: '',
        contextSummary,
        createdAt: new Date(now).toISOString()
      })
      const assistantMessage = this.database.appendChatMessage({
        sessionKey: validated.sessionKey,
        role: 'assistant',
        content: assistantText,
        quoteText: '',
        contextSummary: slideDeck
          ? `${promptSpec.displayTitle} · 共 ${slideDeck.slides.length} 页`
          : relatedPapers
            ? `${promptSpec.displayTitle} · 推荐 ${relatedPapers.papers.length} 篇（已核验 ${verifiedRelatedCount} 篇）`
            : promptSpec.displayTitle,
        ...(finalCitations.length > 0 ? { citations: finalCitations } : {}),
        createdAt: new Date(now + 1).toISOString()
      })

      return {
        skill: validated.skill,
        userMessage,
        assistantMessage,
        ...(slideDeck ? { slideDeck } : {}),
        ...(relatedPapers ? { relatedPapers } : {}),
        latencyMs: Math.max(1, Date.now() - started),
        ...(usage ? { usage } : {})
      }
    } catch (error: unknown) {
      if (isAbortError(error)) {
        throw new Error('科研技能生成请求已取消。')
      }
      throw error
    } finally {
      this.activeTasks.delete(taskId)
    }
  }

  getDocumentTranslationScope(documentId: string): DocumentTranslationScope {
    const validatedId = documentIdSchema.parse(documentId)
    const config = this.readStoredConfig()
    const scope = resolveEffectiveTranslationScope(this.database, validatedId, config.glossary)
    return {
      documentId: validatedId,
      folderId: scope.folder?.id ?? null,
      folderName: scope.folder?.name ?? null,
      inheritGlobalGlossary: scope.folder ? scope.folder.inheritGlobalGlossary : true,
      effectiveGlossaryCount: scope.glossary.length,
      folderGlossaryCount: scope.folderGlossaryCount,
      globalGlossaryCount: scope.globalGlossaryCount,
      scopeFingerprint: scope.scopeFingerprint,
      effectiveGlossary: scope.glossary
    }
  }

  async testConnection(draft?: SaveTranslationSettingsInput): Promise<TranslationTestResult> {
    const storedConfig = this.readStoredConfig()
    let config = storedConfig
    let apiKey = this.readApiKey()
    if (draft !== undefined) {
      const validated = saveTranslationSettingsSchema.parse(draft)
      config = buildStoredConfigFromInput(validated, storedConfig.glossary)
      apiKey = validated.openai.apiKey !== undefined
        ? validated.openai.apiKey.trim() || null
        : this.readApiKey(config.openai.baseUrl)
    }

    const taskId = randomUUID()
    const controller = new AbortController()
    this.activeTasks.set(taskId, { kind: 'test', abort: () => controller.abort() })
    const started = Date.now()

    const sampleBlock: TranslationBlockInput = {
      blockId: 'test-b001',
      kind: 'paragraph',
      sourceText: 'Local offline reader.',
      sourceHash: '0123456789abcdef'
    }

    try {
      const { output, resolvedCommand, usage } = await this.runModelPrompt(
        config,
        apiKey,
        buildAcademicPrompt(config.targetLanguage, [sampleBlock]),
        controller.signal,
        config.provider === 'openai-compatible' ? 25000 : config.cli.timeoutSec * 1000
      )
      if (usage || config.provider === 'openai-compatible') {
        this.usageService.recordUsage({
          usage,
          apiRequests: config.provider === 'openai-compatible' ? 1 : 0
        })
      }
      const parsed = parseBatchTranslationOutput(output, [sampleBlock])
      const sampleOutput = parsed.get(sampleBlock.blockId) ?? output.slice(0, 120)
      return {
        ok: true,
        latencyMs: Math.max(1, Date.now() - started),
        ...formatTestedEngineMeta(config, resolvedCommand),
        sampleOutput,
        resolvedCommand,
        ...(usage ? { usage } : {})
      }
    } catch (error: unknown) {
      const resolvedCommand =
        config.provider === 'cli'
          ? (await resolveConfiguredCli(config.cli, this.env)) ?? undefined
          : undefined
      return {
        ok: false,
        latencyMs: Math.max(1, Date.now() - started),
        ...formatTestedEngineMeta(config, resolvedCommand),
        error: error instanceof Error ? error.message : String(error),
        resolvedCommand
      }
    } finally {
      this.activeTasks.delete(taskId)
    }
  }

  async translatePage(
    input: TranslatePageInput,
    onProgress?: (event: TranslationProgressEvent) => void
  ): Promise<TranslatePageResult> {
    const validated = translatePageInputSchema.parse(input)
    const config = this.readStoredConfig()
    const apiKey = this.readApiKey()
    const started = Date.now()
    const engineMeta = formatTestedEngineMeta(config)
    const billingKind = detectProviderBillingKind(config.provider, config.openai.baseUrl, Boolean(apiKey?.trim()))
    const scope = resolveEffectiveTranslationScope(this.database, validated.documentId, config.glossary)
    const signature = providerSignatureFor(config, scope.scopeFingerprint)

    const existingRows = this.database.getPageTranslations(
      validated.documentId,
      validated.pageNumber,
      config.targetLanguage
    )
    const existingById = new Map(existingRows.map(row => [row.blockId, row]))

    const pendingBlocks: TranslationBlockInput[] = []
    let fromCacheCount = 0

    for (const block of validated.blocks) {
      const cached = existingById.get(block.blockId)
      const scopeMatches =
        !cached?.providerSignature.includes('|scope:') || cached.providerSignature === signature
      if (
        (!validated.force || cached?.providerSignature === 'manual-locked') &&
        cached &&
        cached.sourceHash === block.sourceHash &&
        cached.translatedText.trim() &&
        hasAllExpectedFormulaPlaceholders(block.sourceText, cached.translatedText) &&
        scopeMatches
      ) {
        fromCacheCount += 1
      } else {
        pendingBlocks.push(block)
      }
    }

    if (pendingBlocks.length === 0) {
      if (fromCacheCount > 0) {
        this.usageService.recordUsage({ cacheHitBlocks: fromCacheCount })
      }
      const items = validated.blocks
        .map(block => existingById.get(block.blockId))
        .filter((row): row is TranslatedBlockRecord => Boolean(row))
      return {
        documentId: validated.documentId,
        pageNumber: validated.pageNumber,
        items,
        fromCacheCount,
        translatedCount: 0,
        latencyMs: Math.max(1, Date.now() - started),
        billingKind,
        providerLabel: engineMeta.testedLabel
      }
    }

    const summaryKey = `${DOC_SUMMARY_SETTING_PREFIX}${validated.documentId}`
    let documentSummary = sanitizePromptSnippet(validated.context?.documentSummary ?? '', 500)
    if (documentSummary) {
      this.database.setSetting(summaryKey, documentSummary)
    } else {
      documentSummary = sanitizePromptSnippet(this.database.getSetting(summaryKey) ?? '', 500)
      if (!documentSummary && validated.pageNumber === 1) {
        const p1Title =
          validated.blocks.find(b => b.kind === 'heading')?.sourceText ?? validated.blocks[0]?.sourceText ?? ''
        const p1AbstractIdx = validated.blocks.findIndex(
          b => b.kind === 'heading' && /^abstract\b/i.test(b.sourceText.trim())
        )
        const p1Para =
          (p1AbstractIdx >= 0
            ? validated.blocks.slice(p1AbstractIdx + 1).find(b => b.kind === 'paragraph')
            : undefined) ?? validated.blocks.find(b => b.kind === 'paragraph' && b.sourceText.length >= 40)
        const summaryParts = [
          p1Title ? `标题：${sanitizePromptSnippet(p1Title, 180)}` : '',
          p1Para && p1Para.sourceText !== p1Title ? `摘要：${sanitizePromptSnippet(p1Para.sourceText, 280)}` : ''
        ].filter(Boolean)
        documentSummary = sanitizePromptSnippet(summaryParts.join('；'), 500)
        if (documentSummary) {
          this.database.setSetting(summaryKey, documentSummary)
        }
      }
      if (!documentSummary) {
        const docMeta = this.database.getDocument(validated.documentId)
        if (docMeta?.displayTitle) {
          documentSummary = `标题：${sanitizePromptSnippet(docMeta.displayTitle, 180)}`
        }
      }
    }

    let previousPageTail: string[] = []
    if (
      validated.pageNumber > 1 &&
      !(validated.context?.precedingBlocks && validated.context.precedingBlocks.length > 0)
    ) {
      const prevRows = this.database.getPageTranslations(
        validated.documentId,
        validated.pageNumber - 1,
        config.targetLanguage
      )
      const nonCaptionPrev = prevRows.filter(
        r => r.translatedText.trim().length > 0 && !r.blockId.includes('-caption-')
      )
      const tailPool = nonCaptionPrev.length > 0 ? nonCaptionPrev : prevRows.filter(r => r.translatedText.trim().length > 0)
      previousPageTail = tailPool
        .slice(-2)
        .map(r => sanitizePromptSnippet(r.translatedText, 180))
        .filter(Boolean)
    }

    const knownTranslations = new Map<string, string>()
    for (const row of existingRows) {
      if (row.translatedText.trim()) {
        knownTranslations.set(row.blockId, row.translatedText.trim())
      }
    }
    const blockIndexById = new Map<string, number>()
    validated.blocks.forEach((b, idx) => blockIndexById.set(b.blockId, idx))

    const buildBatchPromptContext = (targetBatch: readonly TranslationBlockInput[]): AcademicPromptContext => {
      const firstIdx = blockIndexById.get(targetBatch[0]?.blockId ?? '') ?? 0
      const precedingAll = firstIdx > 0 ? validated.blocks.slice(0, firstIdx) : []
      const inPageHeadings = precedingAll
        .filter(b => b.kind === 'heading')
        .map(b => sanitizePromptSnippet(b.sourceText, 120))
        .filter(Boolean)
      const sectionHeading =
        inPageHeadings.length > 0
          ? sanitizePromptSnippet(inPageHeadings.slice(-2).join(' > '), 180)
          : sanitizePromptSnippet(validated.context?.sectionHeading ?? '', 180)

      const nonCaptions = precedingAll.filter(b => b.kind !== 'caption')
      const inPagePool = nonCaptions.length > 0 ? nonCaptions : precedingAll
      let precedingPairs: Array<{ sourceText: string; translatedText?: string }> = inPagePool.slice(-3).map(b => ({
        sourceText: b.sourceText,
        translatedText: knownTranslations.get(b.blockId)
      }))

      if (
        precedingPairs.length === 0 &&
        validated.context?.precedingBlocks &&
        validated.context.precedingBlocks.length > 0
      ) {
        precedingPairs = validated.context.precedingBlocks.slice(-3).map(entry => ({
          sourceText: entry.sourceText,
          translatedText: entry.translatedText
        }))
      }

      return {
        ...(documentSummary ? { documentSummary } : {}),
        ...(sectionHeading ? { sectionHeading } : {}),
        ...(previousPageTail.length > 0 ? { previousPageTail } : {}),
        ...(precedingPairs.length > 0 ? { precedingPairs } : {})
      }
    }

    let translatedCount = 0
    let pageUsage: TokenUsageDelta | undefined
    let apiRequests = 0
    const taskId = randomUUID()
    const controller = new AbortController()
    this.activeTasks.set(taskId, {
      kind: 'translate',
      documentId: validated.documentId,
      abort: () => controller.abort()
    })
    try {
      const batches = chunkTranslationBlocks(pendingBlocks)
      for (const batch of batches) {
        if (controller.signal.aborted) throw new TranslationPageError('CANCELLED', '翻译任务已取消。')

        const prompt = buildAcademicPrompt(
          config.targetLanguage,
          batch,
          scope.glossary,
          scope.researchContext,
          buildBatchPromptContext(batch)
        )
        const { output, usage: batchUsage } = await this.runModelPrompt(config, apiKey, prompt, controller.signal)
        // 后端可能已完成请求而忽略取消信号，迟到结果不能覆盖清理或重试后的缓存。
        controller.signal.throwIfAborted()
        if (config.provider === 'openai-compatible') apiRequests += 1
        pageUsage = mergeTokenUsage(pageUsage, batchUsage)
        const mapped = parseBatchTranslationOutput(output, batch)

        const missing: TranslationBlockInput[] = []
        const completedBatch: Array<{ blockId: string; sourceHash: string; translatedText: string }> = []
        for (const block of batch) {
          const text = mapped.get(block.blockId)
          if (text && hasAllExpectedFormulaPlaceholders(block.sourceText, text)) {
            knownTranslations.set(block.blockId, text)
            completedBatch.push({ blockId: block.blockId, sourceHash: block.sourceHash, translatedText: text })
          } else {
            missing.push(block)
          }
        }

        // 若多块批输出不完整、格式偏差或丢失公式占位符，仅对相关块按单块稳健重试与回退
        for (const single of missing) {
          if (controller.signal.aborted) throw new TranslationPageError('CANCELLED', '翻译任务已取消。')
          const singlePrompt = buildAcademicPrompt(
            config.targetLanguage,
            [single],
            scope.glossary,
            scope.researchContext,
            buildBatchPromptContext([single])
          )
          const { output: singleOutput, usage: singleUsage } = await this.runModelPrompt(
            config,
            apiKey,
            singlePrompt,
            controller.signal
          )
          controller.signal.throwIfAborted()
          if (config.provider === 'openai-compatible') apiRequests += 1
          pageUsage = mergeTokenUsage(pageUsage, singleUsage)
          const singleMapped = parseBatchTranslationOutput(singleOutput, [single])
          const retriedText = singleMapped.get(single.blockId)
          if (!retriedText || !hasAllExpectedFormulaPlaceholders(single.sourceText, retriedText)) {
            throw new TranslationPageError(
              'INVALID_CONTENT',
              `块 ${single.blockId} 译文解析失败或公式标记不完整，未保存该批译文。请重试或切换模型。`
            )
          }
          knownTranslations.set(single.blockId, retriedText)
          completedBatch.push({
            blockId: single.blockId,
            sourceHash: single.sourceHash,
            translatedText: retriedText
          })
        }

        if (completedBatch.length > 0) {
          // 请求在途时用户可能又完成了校对。丢弃这些块的迟到结果，也不向前端广播。
          const current = new Map(this.database.getPageTranslations(validated.documentId, validated.pageNumber,
            config.targetLanguage).map(row => [row.blockId, row]))
          const accepted = completedBatch.filter(block => {
            const latest = current.get(block.blockId)
            const previous = existingById.get(block.blockId)
            if (!latest?.providerSignature.startsWith('manual-')) return true
            const unchanged = latest.updatedAt === previous?.updatedAt && latest.translatedText === previous.translatedText &&
              latest.providerSignature === previous.providerSignature
            if (!unchanged) knownTranslations.set(block.blockId, latest.translatedText)
            return unchanged
          })
          if (!accepted.length) continue
          this.database.upsertPageTranslations(
            validated.documentId,
            validated.pageNumber,
            config.targetLanguage,
            signature,
            accepted
          )
          translatedCount += accepted.length
          if (onProgress) {
            const updatedAt = new Date().toISOString()
            onProgress({
              ...(validated.clientRevision !== undefined ? { clientRevision: validated.clientRevision } : {}),
              documentId: validated.documentId,
              pageNumber: validated.pageNumber,
              items: accepted.map(entry => ({
                blockId: entry.blockId,
                sourceHash: entry.sourceHash,
                translatedText: entry.translatedText,
                providerSignature: signature,
                updatedAt
              })),
              completedCount: translatedCount,
              totalCount: pendingBlocks.length
            })
          }
        }
      }

      this.usageService.recordUsage({
        usage: pageUsage,
        apiRequests,
        translatedBlocks: translatedCount,
        translatedPages: translatedCount > 0 ? 1 : 0,
        cacheHitBlocks: fromCacheCount
      })

      let balance: ProviderBalanceSnapshot | null = null
      if (translatedCount > 0 && billingKind === 'deepseek-balance' && apiKey) {
        balance = await this.usageService
          .fetchProviderBalance(
            {
              provider: config.provider,
              baseUrl: config.openai.baseUrl,
              model: config.openai.model,
              cliPreset: config.cli.preset,
              cliModel: config.cli.model,
              apiKey
            },
            3500
          )
          .catch(() => null)
      }

      controller.signal.throwIfAborted()
      const refreshed = this.database.getPageTranslations(
        validated.documentId,
        validated.pageNumber,
        config.targetLanguage
      )
      const refreshedById = new Map(refreshed.map(row => [row.blockId, row]))
      const orderedItems = validated.blocks
        .map(block => refreshedById.get(block.blockId))
        .filter((row): row is TranslatedBlockRecord => Boolean(row))

      return {
        documentId: validated.documentId,
        pageNumber: validated.pageNumber,
        items: orderedItems,
        fromCacheCount,
        translatedCount,
        ...(pageUsage ? { usage: pageUsage } : {}),
        latencyMs: Math.max(1, Date.now() - started),
        billingKind,
        providerLabel: engineMeta.testedLabel,
        ...(balance ? { balance } : {})
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || isAbortError(error)) {
        throw new TranslationPageError('CANCELLED', '翻译任务已取消。')
      }
      throw error
    } finally {
      this.activeTasks.delete(taskId)
    }
  }
}
