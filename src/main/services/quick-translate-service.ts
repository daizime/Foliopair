import { randomUUID } from 'node:crypto'
import type {
  GlossaryEntry,
  QuickTranslateExternalProvider,
  QuickTranslateRequest,
  QuickTranslateResult,
  QuickTranslateSettings,
  SaveQuickTranslateSettingsInput
} from '../../shared/contracts'
import { quickTranslateRequestSchema, saveQuickTranslateSettingsInputSchema } from '../../shared/schemas'
import { QUICK_TRANSLATE_CACHE_KEY, type LibraryDatabase } from './database'
import {
  requestLiteratureResponse,
  validateExternalHttpsUrl,
  type LiteratureRequestOptions
} from './literature-http'
import {
  getSharedOfflineDictionary,
  matchDefinitionsInTranslatedSentence,
  normalizeDictionaryQuery,
  type OfflineDictionary
} from './offline-dictionary'
import { resolveEffectiveTranslationScope } from './research-profile'

export const QUICK_TRANSLATE_SETTINGS_KEY = 'quickTranslate.settings.v1'
export { QUICK_TRANSLATE_CACHE_KEY }

const DEFAULT_SETTINGS: SaveQuickTranslateSettingsInput = {
  enabled: true,
  onlineEnabled: false,
  preferredSource: 'auto'
}

const MAX_CACHE_ENTRIES = 300
const PROVIDER_TIMEOUT_MS = 6000
const BING_TOKEN_TTL_MS = 8 * 60 * 1000
const MYMEMORY_CHUNK_MAX_CHARS = 450
const MAX_BING_HTML_BYTES = 1_500_000
const MAX_JSON_RESPONSE_BYTES = 256_000
const MAX_BING_REDIRECTS = 2
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

type ConcreteExternalProvider = Exclude<QuickTranslateExternalProvider, 'auto'>

interface CachedQuickTranslateEntry {
  key: string
  translatedText: string
  provider: ConcreteExternalProvider
  detectedLanguage?: string
  updatedAt: number
}

interface BingSession {
  apiBaseUrl: string
  ig: string
  iid: string
  key: string
  token: string
  cookie: string
  expiresAt: number
  count: number
}

export type QuickTranslateHttpRequest = (
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  allowInsecureTestBase?: string,
  options?: LiteratureRequestOptions
) => Promise<Response>

export interface QuickTranslateServiceOptions {
  database: LibraryDatabase
  dictionary?: OfflineDictionary
  httpRequest?: QuickTranslateHttpRequest
  bingBaseUrl?: string
  myMemoryBaseUrl?: string
  googleBaseUrl?: string
  allowInsecureTestBase?: string
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message))
}

function normalizeTargetLanguage(raw?: string): string {
  const clean = (raw ?? '').trim()
  if (!clean) return 'zh-CN'
  if (/^(zh|zh-cn|zh-hans|简体中文|中文)$/i.test(clean)) return 'zh-CN'
  if (/^(zh-tw|zh-hant|繁体中文|繁體中文)$/i.test(clean)) return 'zh-TW'
  if (/^(en|en-us|en-gb|english|英语|英文)$/i.test(clean)) return 'en'
  if (/^(ja|jp|japanese|日语|日文)$/i.test(clean)) return 'ja'
  if (/^(ko|korean|韩语|韩文)$/i.test(clean)) return 'ko'
  if (/^(fr|french|法语)$/i.test(clean)) return 'fr'
  if (/^(de|german|德语)$/i.test(clean)) return 'de'
  return clean
}

function isChineseTarget(targetLanguage: string): boolean {
  return targetLanguage === 'zh-CN' || targetLanguage === 'zh-TW'
}

function toBingTargetCode(targetLanguage: string): string {
  if (targetLanguage === 'zh-CN') return 'zh-Hans'
  if (targetLanguage === 'zh-TW') return 'zh-Hant'
  return targetLanguage
}

function inferMyMemorySourceLang(text: string, targetLanguage: string): string {
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latinCount = (text.match(/[a-zA-Z]/g) ?? []).length
  if (cjkCount > latinCount && !isChineseTarget(targetLanguage)) return 'zh-CN'
  if (latinCount >= cjkCount && targetLanguage !== 'en') return 'en'
  if (/[\u3040-\u30ff]/.test(text) && targetLanguage !== 'ja') return 'ja'
  if (/[\uac00-\ud7af]/.test(text) && targetLanguage !== 'ko') return 'ko'
  return targetLanguage === 'en' ? 'zh-CN' : 'en'
}

function splitIntoChunks(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const sentences = text.split(/(?<=[.!?。！？])\s+/)
  const chunks: string[] = []
  let current = ''
  for (const part of sentences) {
    const trimmed = part.trim()
    if (!trimmed) continue
    if (!current) {
      if (trimmed.length <= maxChars) {
        current = trimmed
      } else {
        for (let i = 0; i < trimmed.length; i += maxChars) {
          chunks.push(trimmed.slice(i, i + maxChars))
        }
      }
      continue
    }
    if (current.length + 1 + trimmed.length <= maxChars) {
      current = `${current} ${trimmed}`
    } else {
      chunks.push(current)
      if (trimmed.length <= maxChars) {
        current = trimmed
      } else {
        for (let i = 0; i < trimmed.length; i += maxChars) {
          chunks.push(trimmed.slice(i, i + maxChars))
        }
        current = ''
      }
    }
  }
  if (current) chunks.push(current)
  return chunks.length > 0 ? chunks : [text.slice(0, maxChars)]
}

function extractSetCookiePairs(headers: Headers): Array<[string, string]> {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] }
  const rawList =
    typeof withGetSetCookie.getSetCookie === 'function'
      ? withGetSetCookie.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : []
  const pairs: Array<[string, string]> = []
  for (const item of rawList) {
    const first = item.split(';')[0]?.trim()
    if (!first) continue
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    pairs.push([first.slice(0, eq).trim(), first.slice(eq + 1).trim()])
  }
  return pairs
}

function isAllowedBingRedirect(target: URL, allowInsecureTestBase?: string): boolean {
  if (allowInsecureTestBase) {
    try {
      const testOrigin = new URL(allowInsecureTestBase).origin
      if (target.origin === testOrigin) return true
    } catch {
      // 忽略无效测试基址
    }
  }
  const host = target.hostname.toLowerCase()
  return target.protocol === 'https:' && (host === 'bing.com' || host.endsWith('.bing.com'))
}

async function readBoundedText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('外部翻译响应体积超出安全上限。')
    }
    return text
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const stopReading = (): void => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', stopReading, { once: true })
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        stopReading()
        throw new Error('外部翻译响应体积超出安全上限。')
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', stopReading)
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseBingTranslatorSession(html: string, cookie: string, apiBaseUrl: string): BingSession {
  const igMatch = /IG:"([^"]+)"/.exec(html)
  const iidMatch = /data-iid="([^"]+)"/.exec(html)
  const abuseMatch = /params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/.exec(html)
  if (!igMatch || !abuseMatch) {
    throw new Error('Bing 翻译会话参数解析失败。')
  }
  const durationMs = Number(abuseMatch[3])
  const ttlMs = Number.isFinite(durationMs) && durationMs > 60_000
    ? Math.min(BING_TOKEN_TTL_MS, Math.floor(durationMs * 0.75))
    : BING_TOKEN_TTL_MS
  return {
    apiBaseUrl,
    ig: igMatch[1],
    iid: iidMatch?.[1] || 'translator.5028',
    key: abuseMatch[1],
    token: abuseMatch[2],
    cookie,
    expiresAt: Date.now() + ttlMs,
    count: 1
  }
}

function resolveProviderOrder(preferred: QuickTranslateExternalProvider): ConcreteExternalProvider[] {
  if (preferred === 'mymemory') return ['mymemory', 'bing', 'google']
  if (preferred === 'google') return ['google', 'bing', 'mymemory']
  return ['bing', 'mymemory', 'google']
}

export class QuickTranslateService {
  private readonly database: LibraryDatabase
  private readonly dictionary: OfflineDictionary
  private readonly httpRequest: QuickTranslateHttpRequest
  private readonly bingBaseUrl: string
  private readonly myMemoryBaseUrl: string
  private readonly googleBaseUrl: string
  private readonly allowInsecureTestBase?: string
  private readonly activeControllers = new Map<string, AbortController>()
  private bingSession: BingSession | null = null
  private cacheEntries: CachedQuickTranslateEntry[] | null = null

  constructor(options: QuickTranslateServiceOptions) {
    this.database = options.database
    this.dictionary = options.dictionary ?? getSharedOfflineDictionary()
    this.httpRequest = options.httpRequest ?? requestLiteratureResponse
    this.bingBaseUrl = (options.bingBaseUrl ?? 'https://cn.bing.com').replace(/\/+$/, '')
    this.myMemoryBaseUrl = (options.myMemoryBaseUrl ?? 'https://api.mymemory.translated.net').replace(/\/+$/, '')
    this.googleBaseUrl = (options.googleBaseUrl ?? 'https://translate.googleapis.com').replace(/\/+$/, '')
    this.allowInsecureTestBase = options.allowInsecureTestBase
  }

  private readStoredSettings(): SaveQuickTranslateSettingsInput {
    const raw = this.database.getSetting(QUICK_TRANSLATE_SETTINGS_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    try {
      const parsed = JSON.parse(raw) as Partial<SaveQuickTranslateSettingsInput> & { onlineOptIn?: boolean }
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_SETTINGS.enabled,
        // 旧版本默认联网，单独一个 true 不能证明用户主动开启过该选项。
        onlineEnabled: parsed.onlineOptIn === true && parsed.onlineEnabled === true,
        preferredSource:
          parsed.preferredSource === 'auto' ||
          parsed.preferredSource === 'bing' ||
          parsed.preferredSource === 'mymemory' ||
          parsed.preferredSource === 'google'
            ? parsed.preferredSource
            : DEFAULT_SETTINGS.preferredSource
      }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  getSettings(): QuickTranslateSettings {
    const stored = this.readStoredSettings()
    const stats = this.dictionary.getStats()
    return {
      ...stored,
      dictionaryEntryCount: stats.entryCount,
      dictionaryInflectionCount: stats.inflectionCount
    }
  }

  saveSettings(input: SaveQuickTranslateSettingsInput): QuickTranslateSettings {
    const validated = saveQuickTranslateSettingsInputSchema.parse(input)
    this.database.setSetting(QUICK_TRANSLATE_SETTINGS_KEY, JSON.stringify({
      ...validated,
      onlineOptIn: validated.onlineEnabled
    }))
    if (!validated.enabled || !validated.onlineEnabled) this.cancelAll()
    const stats = this.dictionary.getStats()
    return {
      ...validated,
      dictionaryEntryCount: stats.entryCount,
      dictionaryInflectionCount: stats.inflectionCount
    }
  }

  cancel(requestId?: string): void {
    if (requestId) {
      const controller = this.activeControllers.get(requestId)
      if (controller) {
        controller.abort()
        this.activeControllers.delete(requestId)
      }
      return
    }
    this.cancelAll()
  }

  cancelAll(): void {
    for (const controller of this.activeControllers.values()) {
      controller.abort()
    }
    this.activeControllers.clear()
  }

  /** 重置文献库时，持久缓存由数据库在同一事务中删除。 */
  clearCache(): void {
    this.cancelAll()
    this.cacheEntries = []
    this.bingSession = null
  }

  private readGlobalTranslationContext(): { targetLanguage: string; glossary: GlossaryEntry[] } {
    const raw = this.database.getSetting('translation.settings.v1')
    if (!raw) return { targetLanguage: 'zh-CN', glossary: [] }
    try {
      const parsed = JSON.parse(raw) as { targetLanguage?: unknown; glossary?: unknown }
      const targetLanguage =
        typeof parsed.targetLanguage === 'string' && parsed.targetLanguage.trim()
          ? parsed.targetLanguage.trim()
          : 'zh-CN'
      const glossary = Array.isArray(parsed.glossary)
        ? parsed.glossary.filter(
            (item): item is GlossaryEntry =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as GlossaryEntry).source === 'string' &&
              typeof (item as GlossaryEntry).target === 'string'
          )
        : []
      return { targetLanguage, glossary }
    } catch {
      return { targetLanguage: 'zh-CN', glossary: [] }
    }
  }

  private lookupEffectiveGlossary(
    query: string,
    documentId?: string
  ): { entry: GlossaryEntry; scopeLabel: string } | null {
    const normQuery = normalizeDictionaryQuery(query)
    if (!normQuery) return null
    const { glossary: globalGlossary } = this.readGlobalTranslationContext()
    let entries = globalGlossary
    let scopeLabel = '全局词库'
    if (documentId) {
      try {
        const scope = resolveEffectiveTranslationScope(this.database, documentId, globalGlossary)
        entries = scope.glossary
        if (scope.folder) {
          scopeLabel = `分类「${scope.folder.name}」词库`
        }
      } catch {
        entries = globalGlossary
      }
    }
    for (const entry of entries) {
      const normSource = normalizeDictionaryQuery(entry.source)
      if (!normSource) continue
      if (
        normSource === normQuery ||
        normSource.replace(/-/g, ' ') === normQuery.replace(/-/g, ' ')
      ) {
        return { entry, scopeLabel }
      }
    }
    return null
  }

  private loadCache(): CachedQuickTranslateEntry[] {
    if (this.cacheEntries) return this.cacheEntries
    const raw = this.database.getSetting(QUICK_TRANSLATE_CACHE_KEY)
    if (!raw) {
      this.cacheEntries = []
      return this.cacheEntries
    }
    try {
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) {
        this.cacheEntries = []
        return this.cacheEntries
      }
      this.cacheEntries = parsed
        .filter(
          (item): item is CachedQuickTranslateEntry =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof item.key === 'string' &&
            typeof item.translatedText === 'string' &&
            (item.provider === 'bing' || item.provider === 'mymemory' || item.provider === 'google')
        )
        .slice(0, MAX_CACHE_ENTRIES)
      return this.cacheEntries
    } catch {
      this.cacheEntries = []
      return this.cacheEntries
    }
  }

  private saveCache(entries: CachedQuickTranslateEntry[]): void {
    this.cacheEntries = entries.slice(0, MAX_CACHE_ENTRIES)
    try {
      this.database.setSetting(QUICK_TRANSLATE_CACHE_KEY, JSON.stringify(this.cacheEntries))
    } catch {
      // 缓存写入失败不阻断即时翻译返回
    }
  }

  private readCacheHit(key: string): CachedQuickTranslateEntry | null {
    const entries = this.loadCache()
    const index = entries.findIndex(item => item.key === key)
    if (index === -1) return null
    const hit = entries[index]
    if (index > 0) {
      entries.splice(index, 1)
      entries.unshift({ ...hit, updatedAt: Date.now() })
      this.saveCache(entries)
    }
    return hit
  }

  private writeCacheHit(
    key: string,
    translatedText: string,
    provider: ConcreteExternalProvider,
    detectedLanguage?: string
  ): void {
    const entries = this.loadCache().filter(item => item.key !== key)
    entries.unshift({
      key,
      translatedText,
      provider,
      ...(detectedLanguage ? { detectedLanguage } : {}),
      updatedAt: Date.now()
    })
    this.saveCache(entries)
  }

  private async request(
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    options?: LiteratureRequestOptions
  ): Promise<Response> {
    signal.throwIfAborted()
    const response = await this.httpRequest(url, headers, signal, this.allowInsecureTestBase, options)
    if (signal.aborted) {
      void response.body?.cancel().catch(() => {})
      signal.throwIfAborted()
    }
    return response
  }

  private async ensureBingSession(signal: AbortSignal, forceRefresh = false): Promise<BingSession> {
    if (!forceRefresh && this.bingSession && Date.now() < this.bingSession.expiresAt) {
      return this.bingSession
    }
    let currentUrl = new URL(`${this.bingBaseUrl}/translator`)
    const cookieJar = new Map<string, string>()

    for (let hop = 0; hop <= MAX_BING_REDIRECTS; hop += 1) {
      const cookieHeader = Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ')
      const res = await this.request(
        currentUrl,
        {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...(cookieHeader ? { Cookie: cookieHeader } : {})
        },
        signal
      )
      for (const [k, v] of extractSetCookiePairs(res.headers)) {
        cookieJar.set(k, v)
      }
      if (res.status >= 300 && res.status < 400 && hop < MAX_BING_REDIRECTS) {
        const location = res.headers.get('location')
        await res.body?.cancel().catch(() => {})
        if (!location) break
        const nextUrl = validateExternalHttpsUrl(new URL(location, currentUrl).toString(), this.allowInsecureTestBase)
        if (!isAllowedBingRedirect(nextUrl, this.allowInsecureTestBase)) {
          throw new Error('Bing 翻译跳转目标超出受信任域名。')
        }
        currentUrl = nextUrl
        continue
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`Bing 翻译页面初始化失败（HTTP ${res.status}）。`)
      }
      const html = await readBoundedText(res, MAX_BING_HTML_BYTES, signal)
      signal.throwIfAborted()
      const finalCookie = Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ')
      const basePath = currentUrl.pathname.replace(/\/translator(?:\/.*)?$/i, '')
      const apiBaseUrl = `${currentUrl.origin}${basePath}`.replace(/\/+$/, '')
      this.bingSession = parseBingTranslatorSession(html, finalCookie, apiBaseUrl)
      return this.bingSession
    }
    throw new Error('Bing 翻译页面重定向次数过多。')
  }

  private async translateViaBing(
    text: string,
    targetLanguage: string,
    signal: AbortSignal
  ): Promise<{ translatedText: string; detectedLanguage?: string }> {
    const attempt = async (forceRefresh: boolean): Promise<{ translatedText: string; detectedLanguage?: string }> => {
      const session = await this.ensureBingSession(signal, forceRefresh)
      const count = session.count
      session.count += 1
      const url = new URL(
        `${session.apiBaseUrl}/ttranslatev3?isVertical=1&&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(session.iid)}.${count}`
      )
      const body = new URLSearchParams({
        fromLang: 'auto-detect',
        text,
        to: toBingTargetCode(targetLanguage),
        token: session.token,
        key: session.key,
        tryFetchingGenderDebiasedTranslations: 'true'
      }).toString()
      const res = await this.request(
        url,
        {
          'User-Agent': BROWSER_USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: `${session.apiBaseUrl}/translator`,
          ...(session.cookie ? { Cookie: session.cookie } : {})
        },
        signal,
        { method: 'POST', body }
      )
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`Bing 翻译接口返回 HTTP ${res.status}。`)
      }
      const payload = JSON.parse(await readBoundedText(res, MAX_JSON_RESPONSE_BYTES, signal)) as unknown
      if (Array.isArray(payload)) {
        const first = payload[0] as
          | {
              translations?: Array<{ text?: string }>
              detectedLanguage?: { language?: string }
            }
          | undefined
        const translatedText = first?.translations?.[0]?.text?.trim()
        if (translatedText) {
          return {
            translatedText,
            ...(first?.detectedLanguage?.language ? { detectedLanguage: first.detectedLanguage.language } : {})
          }
        }
      }
      throw new Error('Bing 翻译返回内容为空或会话已失效。')
    }

    try {
      return await attempt(false)
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw error
      this.bingSession = null
      return attempt(true)
    }
  }

  private async translateViaMyMemory(
    text: string,
    targetLanguage: string,
    signal: AbortSignal
  ): Promise<{ translatedText: string; detectedLanguage?: string }> {
    const sourceLang = inferMyMemorySourceLang(text, targetLanguage)
    const chunks = splitIntoChunks(text, MYMEMORY_CHUNK_MAX_CHARS)
    const outputs: string[] = []
    for (const chunk of chunks) {
      const url = new URL(
        `${this.myMemoryBaseUrl}/get?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(`${sourceLang}|${targetLanguage}`)}`
      )
      const res = await this.request(
        url,
        {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'application/json'
        },
        signal
      )
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`MyMemory 翻译接口返回 HTTP ${res.status}。`)
      }
      const data = JSON.parse(await readBoundedText(res, MAX_JSON_RESPONSE_BYTES, signal)) as {
        responseStatus?: number | string
        responseData?: { translatedText?: string }
      }
      const statusNum = Number(data.responseStatus ?? 200)
      const translated = data.responseData?.translatedText?.trim() ?? ''
      if (statusNum !== 200 || !translated || /^MYMEMORY WARNING:/i.test(translated)) {
        throw new Error('MyMemory 翻译配额已满或返回无效结果。')
      }
      outputs.push(translated)
    }
    return {
      translatedText: outputs.join(isChineseTarget(targetLanguage) ? '' : ' '),
      detectedLanguage: sourceLang
    }
  }

  private async translateViaGoogle(
    text: string,
    targetLanguage: string,
    signal: AbortSignal
  ): Promise<{ translatedText: string; detectedLanguage?: string }> {
    const url = new URL(
      `${this.googleBaseUrl}/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLanguage)}&dt=t&q=${encodeURIComponent(text)}`
    )
    const res = await this.request(
      url,
      {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json'
      },
      signal
    )
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new Error(`Google 翻译接口返回 HTTP ${res.status}。`)
    }
    const data = JSON.parse(await readBoundedText(res, MAX_JSON_RESPONSE_BYTES, signal)) as unknown
    if (!Array.isArray(data) || !Array.isArray(data[0])) {
      throw new Error('Google 翻译返回格式异常。')
    }
    const translatedText = (data[0] as unknown[])
      .map(seg => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
      .trim()
    if (!translatedText) {
      throw new Error('Google 翻译返回为空。')
    }
    const detectedLanguage = typeof data[2] === 'string' ? data[2] : undefined
    return {
      translatedText,
      ...(detectedLanguage ? { detectedLanguage } : {})
    }
  }

  private async translateViaProvider(
    provider: ConcreteExternalProvider,
    text: string,
    targetLanguage: string,
    parentSignal: AbortSignal
  ): Promise<{ translatedText: string; detectedLanguage?: string }> {
    // 整个通道共享一次时限，涵盖会话初始化、重定向、分片和响应体读取。
    parentSignal.throwIfAborted()
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), PROVIDER_TIMEOUT_MS)
    const signal = AbortSignal.any([parentSignal, deadline.signal])
    let onAbort!: () => void
    const interrupted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const translate = provider === 'bing'
        ? this.translateViaBing(text, targetLanguage, signal)
        : provider === 'mymemory'
          ? this.translateViaMyMemory(text, targetLanguage, signal)
          : this.translateViaGoogle(text, targetLanguage, signal)
      // 对不响应 AbortSignal 的传输同样及时结束等待。
      return await Promise.race([translate, interrupted])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
  }

  async lookup(input: QuickTranslateRequest): Promise<QuickTranslateResult> {
    const validated = quickTranslateRequestSchema.parse(input)
    const settings = this.readStoredSettings()
    if (!settings.enabled) {
      throw new Error('划词即时翻译已关闭。')
    }
    const cleanQuery = validated.text.replace(/\s+/g, ' ').trim()
    const { targetLanguage: defaultTarget } = this.readGlobalTranslationContext()
    const targetLanguage = normalizeTargetLanguage(validated.targetLanguage ?? defaultTarget)

    // 第 1 层：有效个人/分类术语词库（0 毫秒、0 网络、最高优先级）
    const glossaryHit = this.lookupEffectiveGlossary(cleanQuery, validated.documentId)
    if (glossaryHit) {
      const definitions = [{ pos: '术语', meaning: glossaryHit.entry.target }]
      const contextMatch = matchDefinitionsInTranslatedSentence(definitions, validated.translatedSentence)
      return {
        source: 'glossary',
        query: cleanQuery,
        translatedText: glossaryHit.entry.target,
        definitions,
        ...(contextMatch ? { contextMatch } : {}),
        glossaryScopeLabel: glossaryHit.scopeLabel
      }
    }

    // 第 2 层：随包离线英汉词典（ECDICT + 词形还原 + 结合当前页译文反查本句译法）
    if (validated.mode === 'word' && isChineseTarget(targetLanguage)) {
      const dictHit = this.dictionary.lookup(cleanQuery)
      if (dictHit) {
        const contextMatch = matchDefinitionsInTranslatedSentence(dictHit.definitions, validated.translatedSentence)
        return {
          source: 'offline-dict',
          query: cleanQuery,
          translatedText: dictHit.conciseText,
          ...(dictHit.phonetic ? { phonetic: dictHit.phonetic } : {}),
          ...(dictHit.lemma ? { lemma: dictHit.lemma } : {}),
          definitions: dictHit.definitions,
          ...(contextMatch ? { contextMatch } : {})
        }
      }
    }

    // 第 3 层：本地持久 LRU 缓存（二次划到同一短语/句子零网络秒出）
    const cacheKey = `${targetLanguage}|${validated.mode}|${cleanQuery.toLowerCase()}`
    const cached = this.readCacheHit(cacheKey)
    if (cached) {
      const contextMatch =
        validated.mode === 'word'
          ? matchDefinitionsInTranslatedSentence([{ pos: '', meaning: cached.translatedText }], validated.translatedSentence)
          : undefined
      return {
        source: 'local-cache',
        cachedFrom: cached.provider,
        query: cleanQuery,
        translatedText: cached.translatedText,
        ...(cached.detectedLanguage ? { detectedLanguage: cached.detectedLanguage } : {}),
        ...(contextMatch ? { contextMatch } : {})
      }
    }

    // 第 4 层：主进程受控免费外部翻译通道（受设置页开关控制）
    if (!settings.onlineEnabled) {
      return {
        source: 'offline-dict',
        query: cleanQuery,
        translatedText: '',
        offlineOnlyBlocked: true
      }
    }

    const requestId = validated.requestId ?? randomUUID()
    const existingController = this.activeControllers.get(requestId)
    if (existingController) existingController.abort()
    const controller = new AbortController()
    this.activeControllers.set(requestId, controller)
    const providers = resolveProviderOrder(settings.preferredSource)

    try {
      let lastError: unknown = null
      for (const provider of providers) {
        if (controller.signal.aborted) {
          throw new Error('划词即时翻译请求已取消。')
        }
        try {
          const response = await this.translateViaProvider(provider, cleanQuery, targetLanguage, controller.signal)
          controller.signal.throwIfAborted()
          this.writeCacheHit(cacheKey, response.translatedText, provider, response.detectedLanguage)
          const contextMatch =
            validated.mode === 'word'
              ? matchDefinitionsInTranslatedSentence(
                  [{ pos: '', meaning: response.translatedText }],
                  validated.translatedSentence
                )
              : undefined
          return {
            source: provider,
            query: cleanQuery,
            translatedText: response.translatedText,
            ...(response.detectedLanguage ? { detectedLanguage: response.detectedLanguage } : {}),
            ...(contextMatch ? { contextMatch } : {})
          }
        } catch (error) {
          if (controller.signal.aborted) {
            throw new Error('划词即时翻译请求已取消。')
          }
          lastError = error
        }
      }
      if (lastError instanceof Error && /拒绝访问本机/.test(lastError.message)) {
        throw lastError
      }
      throw new Error('外部免费翻译暂时不可用，请稍后重试或点击「AI 精解」。')
    } finally {
      if (this.activeControllers.get(requestId) === controller) {
        this.activeControllers.delete(requestId)
      }
    }
  }
}
