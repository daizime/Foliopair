import { hasControlCharacters, MAX_PDF_BYTES, type OpenWebPdfInput, type OpenWebPdfResult } from '../../shared/contracts'
import { openWebPdfInputSchema } from '../../shared/schemas'
import { PdfStreamHeaderError, validatePdfHeader, type DocumentService } from './document-service'
import { requestLiteratureResponse, validateExternalHttpsUrl } from './literature-http'
import { detectDirectPaperIdentifier } from './literature-search-service'
import {
  rewriteKnownAcademicPdfUrl,
  selectPreferredOpenAlexPdfUrls,
  type OpenAlexLocationLike,
  type RewrittenAcademicPdfTarget
} from './openalex-locations'

export { rewriteKnownAcademicPdfUrl, type RewrittenAcademicPdfTarget }

const DEFAULT_OPENALEX_BASE = 'https://api.openalex.org'
const WEB_PDF_USER_AGENT = 'Foliopair (Academic Reader)'
const FETCH_TIMEOUT_MS = 30_000
const METADATA_TIMEOUT_MS = 12_000
const HTML_MAX_BYTES = 512 * 1024
const MAX_REDIRECT_HOPS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const LOGIN_WALL_STATUSES = new Set([401, 403, 407, 429, 451, 503])

export interface ExtractedHtmlPaperMetadata {
  pdfUrl: string | null
  title: string | null
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
}

function parseTagAttributes(tagSource: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const attrRe = /([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(tagSource)) !== null) {
    const key = match[1].toLowerCase()
    const rawValue = match[2] ?? match[3] ?? match[4] ?? ''
    attrs[key] = decodeHtmlEntities(rawValue).trim()
  }
  return attrs
}

function resolveHttpUrl(candidate: string, baseUrl: string): string | null {
  const cleaned = candidate.trim()
  if (!cleaned || hasControlCharacters(cleaned)) return null
  try {
    const resolved = new URL(cleaned, baseUrl)
    if (!['http:', 'https:'].includes(resolved.protocol)) return null
    return resolved.toString()
  } catch {
    return null
  }
}

function normalizeExtractedTitle(raw: string | undefined): string | null {
  if (!raw) return null
  const clean = Array.from(raw)
    .filter(ch => {
      const code = ch.charCodeAt(0)
      return code > 0x1f && code !== 0x7f
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240)
  return clean || null
}

/** 从论文详情页 HTML 提取 citation_pdf_url、alternate PDF 链接与标题。 */
export function extractHtmlPaperMetadata(html: string, baseUrl: string): ExtractedHtmlPaperMetadata {
  let pdfUrl: string | null = null
  let citationTitle: string | null = null
  let ogTitle: string | null = null

  const metaRe = /<meta\b([^>]*)>/gi
  let match: RegExpExecArray | null
  while ((match = metaRe.exec(html)) !== null) {
    const attrs = parseTagAttributes(match[1])
    const key = (attrs.name || attrs.property || '').toLowerCase()
    const content = attrs.content || ''
    if (!content) continue
    if (!pdfUrl && key === 'citation_pdf_url') {
      pdfUrl = resolveHttpUrl(content, baseUrl)
    } else if (!citationTitle && key === 'citation_title') {
      citationTitle = normalizeExtractedTitle(content)
    } else if (!ogTitle && (key === 'og:title' || key === 'dc.title' || key === 'twitter:title')) {
      ogTitle = normalizeExtractedTitle(content)
    }
  }

  if (!pdfUrl) {
    const linkRe = /<link\b([^>]*)>/gi
    while ((match = linkRe.exec(html)) !== null) {
      const attrs = parseTagAttributes(match[1])
      const rel = (attrs.rel || '').toLowerCase().split(/\s+/)
      const type = (attrs.type || '').toLowerCase()
      if (rel.includes('alternate') && type.includes('application/pdf') && attrs.href) {
        const candidate = resolveHttpUrl(attrs.href, baseUrl)
        if (candidate) {
          pdfUrl = candidate
          break
        }
      }
    }
  }

  if (!pdfUrl) {
    let baseOrigin: string | null = null
    try {
      baseOrigin = new URL(baseUrl).origin
    } catch {
      baseOrigin = null
    }
    if (baseOrigin) {
      const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
      while ((match = anchorRe.exec(html)) !== null) {
        const attrs = parseTagAttributes(match[1])
        if (!attrs.href) continue
        const candidate = resolveHttpUrl(attrs.href, baseUrl)
        if (!candidate) continue
        try {
          const parsed = new URL(candidate)
          if (parsed.origin !== baseOrigin) continue
          if (/\.pdf(?:$|[?#])/i.test(parsed.pathname) || /\/pdf(?:\/|$)/i.test(parsed.pathname)) {
            pdfUrl = candidate
            break
          }
        } catch {
          // 忽略格式异常的锚点 URL
        }
      }
    }
  }

  let htmlTitle: string | null = null
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (titleMatch) {
    htmlTitle = normalizeExtractedTitle(decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '')))
  }

  return {
    pdfUrl,
    title: citationTitle || ogTitle || htmlTitle
  }
}

function derivePdfFilename(titleHint: string | null | undefined, finalUrl: string): string {
  const fromTitle = (titleHint ?? '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
  if (fromTitle) {
    return fromTitle.toLowerCase().endsWith('.pdf') ? fromTitle : `${fromTitle}.pdf`
  }
  try {
    const seg = new URL(finalUrl).pathname.split('/').filter(Boolean).pop() ?? 'web-paper'
    const clean = seg.replace(/[\\/:*?"<>|]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80)
    if (clean) return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`
  } catch {
    // 忽略 URL 解析失败并退回默认文件名
  }
  return 'web-paper.pdf'
}

function concatUint8Chunks(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function prependChunkToReader(
  headChunk: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array> | null
): ReadableStream<Uint8Array> {
  let emittedHead = false
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!emittedHead) {
        emittedHead = true
        if (headChunk.byteLength > 0) controller.enqueue(headChunk)
        if (!reader) controller.close()
        return
      }
      if (!reader) {
        controller.close()
        return
      }
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      if (value && value.byteLength > 0) controller.enqueue(value)
    },
    cancel(reason) {
      return reader?.cancel(reason).catch(() => {})
    }
  })
}

async function readBoundedTextFromChunks(
  initialChunks: readonly Uint8Array[],
  initialBytes: number,
  reader: ReadableStreamDefaultReader<Uint8Array> | null,
  maxBytes: number
): Promise<string> {
  const chunks = [...initialChunks]
  let total = initialBytes
  if (reader) {
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        const remain = maxBytes - total
        if (value.byteLength >= remain) {
          chunks.push(value.subarray(0, remain))
          total += remain
          await reader.cancel().catch(() => {})
          break
        }
        chunks.push(value)
        total += value.byteLength
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(concatUint8Chunks(chunks, total))
}

export interface WebPdfCookieFetchProvider {
  hasPersistedCookies(url: URL): Promise<boolean>
  fetchWithCookies(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<Response>
  getUserAgent?(): string
}

export interface WebPdfServiceOptions {
  documents: DocumentService
  fetchImpl?: typeof fetch
  cookieFetch?: WebPdfCookieFetchProvider
  openAlexBaseUrl?: string
  allowInsecureTestBase?: string
}

/** 负责将网页 URL / DOI / arXiv 直连、HTML 元信息或撞墙状态转化为本地流式入库或内嵌认证触发信息。 */
export class WebPdfService {
  private readonly documents: DocumentService
  private readonly fetchImpl?: typeof fetch
  private readonly cookieFetch?: WebPdfCookieFetchProvider
  private readonly openAlexBaseUrl: string
  private readonly allowInsecureTestBase?: string

  constructor(options: WebPdfServiceOptions) {
    this.documents = options.documents
    this.fetchImpl = options.fetchImpl
    this.cookieFetch = options.cookieFetch
    this.openAlexBaseUrl = (options.openAlexBaseUrl ?? DEFAULT_OPENALEX_BASE).replace(/\/+$/, '')
    this.allowInsecureTestBase = options.allowInsecureTestBase
  }

  private async fetchExternalWithRedirects(
    rawUrl: string,
    headers: Record<string, string>,
    timeoutMs: number,
    operationSignal: AbortSignal,
    credentialOrigin?: string
  ): Promise<{ response: Response; finalUrl: string }> {
    const signal = AbortSignal.any([operationSignal, AbortSignal.timeout(timeoutMs)])
    let currentUrl = validateExternalHttpsUrl(rawUrl, this.allowInsecureTestBase)

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      signal.throwIfAborted()
      const response =
        this.cookieFetch && currentUrl.origin === credentialOrigin
          ? await this.cookieFetch.fetchWithCookies(currentUrl, headers, signal)
          : this.fetchImpl
            ? await this.fetchImpl(currentUrl.toString(), { headers, redirect: 'manual', signal })
            : await requestLiteratureResponse(currentUrl, headers, signal, this.allowInsecureTestBase)
      if (!REDIRECT_STATUSES.has(response.status)) {
        return { response, finalUrl: currentUrl.toString() }
      }
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location) throw new Error('学术链接收到缺少目标地址的重定向。')
      if (hop === MAX_REDIRECT_HOPS) break
      currentUrl = validateExternalHttpsUrl(new URL(location, currentUrl).toString(), this.allowInsecureTestBase)
    }
    throw new Error('学术链接重定向次数过多。')
  }

  private async lookupOpenAlexDoiTarget(
    doi: string,
    signal: AbortSignal
  ): Promise<{ pdfUrls: string[]; title: string | null } | null> {
    try {
      const encodedPath = doi.split('/').map(encodeURIComponent).join('/')
      const endpoint = `${this.openAlexBaseUrl}/works/https://doi.org/${encodedPath}`
      const { response } = await this.fetchExternalWithRedirects(
        endpoint,
        { 'User-Agent': WEB_PDF_USER_AGENT, Accept: 'application/json' },
        METADATA_TIMEOUT_MS,
        signal
      )
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        return null
      }
      const data = (await response.json()) as {
        title?: string | null
        open_access?: { oa_url?: string | null } | null
        best_oa_location?: OpenAlexLocationLike | null
        primary_location?: OpenAlexLocationLike | null
        locations?: OpenAlexLocationLike[] | null
      }
      return {
        pdfUrls: selectPreferredOpenAlexPdfUrls(data),
        title: normalizeExtractedTitle(data.title ?? undefined)
      }
    } catch {
      signal.throwIfAborted()
      return null
    }
  }

  async openFromUrl(
    input: OpenWebPdfInput,
    signal: AbortSignal = new AbortController().signal
  ): Promise<OpenWebPdfResult> {
    signal.throwIfAborted()
    const validated = openWebPdfInputSchema.parse(input)
    const temporary = validated.temporary ?? true
    const explicitTitle = normalizeExtractedTitle(validated.title)
    const identifier = detectDirectPaperIdentifier(validated.url)

    let primaryTarget: string
    let fallbackLanding: string
    let fallbackPdfUrls: string[] = []
    let fallbackHtmlUrl: string | null = null
    let initialTitle: string | null = explicitTitle

    if (identifier?.kind === 'arxiv') {
      primaryTarget = `https://arxiv.org/pdf/${identifier.value}.pdf`
      fallbackLanding = `https://arxiv.org/abs/${identifier.value}`
    } else if (identifier?.kind === 'doi') {
      const doiUrl = `https://doi.org/${identifier.value}`
      fallbackLanding = doiUrl
      const oa = await this.lookupOpenAlexDoiTarget(identifier.value, signal)
      if (!initialTitle && oa?.title) initialTitle = oa.title
      if (oa?.pdfUrls.length) {
        primaryTarget = oa.pdfUrls[0]
        fallbackPdfUrls = oa.pdfUrls.slice(1, 3)
        fallbackHtmlUrl = doiUrl
      } else {
        primaryTarget = doiUrl
      }
    } else {
      const checked = validateExternalHttpsUrl(validated.url, this.allowInsecureTestBase).toString()
      const rewritten = rewriteKnownAcademicPdfUrl(checked)
      primaryTarget = rewritten ? rewritten.pdfUrl : checked
      fallbackLanding = rewritten ? rewritten.landingUrl : checked
    }

    const attemptOpen = async (
      targetUrl: string,
      landingUrl: string,
      titleHint: string | null,
      depth: number,
      remainingFallbacks: readonly string[],
      credentialOrigin?: string
    ): Promise<OpenWebPdfResult> => {
      const userAgent =
        credentialOrigin && this.cookieFetch?.getUserAgent
          ? this.cookieFetch.getUserAgent() || WEB_PDF_USER_AGENT
          : WEB_PDF_USER_AGENT
      const { response, finalUrl } = await this.fetchExternalWithRedirects(
        targetUrl,
        {
          'User-Agent': userAgent,
          Accept: 'application/pdf,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8'
        },
        FETCH_TIMEOUT_MS,
        signal,
        credentialOrigin
      )

      if (LOGIN_WALL_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {})
        if (remainingFallbacks.length > 0) {
          return attemptOpen(
            remainingFallbacks[0],
            landingUrl,
            titleHint,
            depth,
            remainingFallbacks.slice(1),
            credentialOrigin
          )
        }
        if (fallbackHtmlUrl && depth === 0 && targetUrl !== fallbackHtmlUrl) {
          return attemptOpen(fallbackHtmlUrl, landingUrl, titleHint, 1, [], credentialOrigin)
        }
        return {
          status: 'requires-web-login',
          landingUrl,
          attemptedPdfUrl: finalUrl,
          suggestedTitle: titleHint,
          reason: `远端学术站点返回 HTTP ${response.status}，需要浏览器登录态或人机校验后获取 PDF。`
        }
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        if (remainingFallbacks.length > 0) {
          return attemptOpen(
            remainingFallbacks[0],
            landingUrl,
            titleHint,
            depth,
            remainingFallbacks.slice(1),
            credentialOrigin
          )
        }
        if (fallbackHtmlUrl && depth === 0 && targetUrl !== fallbackHtmlUrl) {
          return attemptOpen(fallbackHtmlUrl, landingUrl, titleHint, 1, [], credentialOrigin)
        }
        throw new Error(`加载网页 PDF 失败（HTTP ${response.status}）。`)
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
      const contentLengthHeader = Number.parseInt(response.headers.get('content-length') ?? '', 10)
      const expectedContentLength = Number.isFinite(contentLengthHeader) ? contentLengthHeader : undefined

      if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
        const htmlReader = response.body?.getReader() ?? null
        const html = htmlReader
          ? await readBoundedTextFromChunks([], 0, htmlReader, HTML_MAX_BYTES)
          : await response.text()
        const meta = extractHtmlPaperMetadata(html, finalUrl)
        const nextTitle = titleHint || meta.title
        if (meta.pdfUrl && meta.pdfUrl !== finalUrl && depth === 0) {
          return attemptOpen(meta.pdfUrl, finalUrl, nextTitle, 1, [], credentialOrigin)
        }
        if (remainingFallbacks.length > 0) {
          return attemptOpen(
            remainingFallbacks[0],
            landingUrl,
            nextTitle,
            depth,
            remainingFallbacks.slice(1),
            credentialOrigin
          )
        }
        return {
          status: 'requires-web-login',
          landingUrl: finalUrl,
          attemptedPdfUrl: meta.pdfUrl,
          suggestedTitle: nextTitle,
          reason: '该网页未包含可直接读取的公开 PDF 直链（可能需要登录或页面交互下载）。'
        }
      }

      let reader: ReadableStreamDefaultReader<Uint8Array> | null = response.body?.getReader() ?? null
      const headChunks: Uint8Array[] = []
      let headBytes = 0

      if (reader) {
        while (headBytes < 8) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          headChunks.push(value)
          headBytes += value.byteLength
        }
      } else {
        const fallbackBuf = new Uint8Array(await response.arrayBuffer())
        if (fallbackBuf.byteLength > 0) {
          headChunks.push(fallbackBuf)
          headBytes = fallbackBuf.byteLength
        }
        reader = null
      }

      const headBuf = concatUint8Chunks(headChunks, headBytes)
      if (headBuf.byteLength >= 8 && validatePdfHeader(headBuf)) {
        if (expectedContentLength !== undefined && expectedContentLength > MAX_PDF_BYTES) {
          await reader?.cancel().catch(() => {})
          throw new Error('远端 PDF 超过 100 MiB 大小限制。')
        }
        if (signal.aborted) {
          await reader?.cancel().catch(() => {})
          signal.throwIfAborted()
        }
        const stream = prependChunkToReader(headBuf, reader)
        try {
          const imported = await this.documents.importStream({
            originalFilename: derivePdfFilename(titleHint, finalUrl),
            stream,
            expectedContentLength,
            temporary,
            sourceUrl: landingUrl,
            title: titleHint ?? undefined,
            tags: validated.tags,
            folderId: validated.folderId
          })
          return {
            status: imported.status,
            document: imported.document,
            resolvedPdfUrl: finalUrl
          }
        } catch (error: unknown) {
          if (error instanceof PdfStreamHeaderError) {
            return {
              status: 'requires-web-login',
              landingUrl,
              attemptedPdfUrl: finalUrl,
              suggestedTitle: titleHint,
              reason: '远端返回内容不是有效的 PDF 文件，建议在内嵌网页标签页中查看并点击下载。'
            }
          }
          throw error
        }
      }

      const html = await readBoundedTextFromChunks(headChunks, headBytes, reader, HTML_MAX_BYTES)
      const meta = extractHtmlPaperMetadata(html, finalUrl)
      const nextTitle = titleHint || meta.title
      if (meta.pdfUrl && meta.pdfUrl !== finalUrl && depth === 0) {
        return attemptOpen(meta.pdfUrl, finalUrl, nextTitle, 1, [], credentialOrigin)
      }
      if (remainingFallbacks.length > 0) {
        return attemptOpen(
          remainingFallbacks[0],
          landingUrl,
          nextTitle,
          depth,
          remainingFallbacks.slice(1),
          credentialOrigin
        )
      }
      return {
        status: 'requires-web-login',
        landingUrl: finalUrl,
        attemptedPdfUrl: meta.pdfUrl || finalUrl,
        suggestedTitle: nextTitle,
        reason: '该链接返回的不是直接 PDF 文件（可能触发登录页或人机拦截），可在内嵌网页标签页中打开获取。'
      }
    }

    const anonymousResult = await attemptOpen(primaryTarget, fallbackLanding, initialTitle, 0, fallbackPdfUrls)
    signal.throwIfAborted()
    if (anonymousResult.status !== 'requires-web-login' || !this.cookieFetch) {
      return anonymousResult
    }

    const cookieCandidates: string[] = []
    for (const candidate of [anonymousResult.attemptedPdfUrl, anonymousResult.landingUrl, primaryTarget]) {
      if (!candidate || cookieCandidates.includes(candidate)) continue
      try {
        validateExternalHttpsUrl(candidate, this.allowInsecureTestBase)
        cookieCandidates.push(candidate)
      } catch {
        // 忽略不合法候选地址
      }
    }

    for (const candidate of cookieCandidates) {
      const url = new URL(candidate)
      try {
        if (!(await this.cookieFetch.hasPersistedCookies(url))) continue
        signal.throwIfAborted()
        const cookieResult = await attemptOpen(
          candidate,
          anonymousResult.landingUrl,
          anonymousResult.suggestedTitle,
          0,
          [],
          url.origin
        )
        if (cookieResult.status !== 'requires-web-login') return cookieResult
      } catch {
        signal.throwIfAborted()
        // 检查或复用登录态失败时继续尝试其他候选，最终回退内嵌验证。
      }
    }
    signal.throwIfAborted()
    return anonymousResult
  }
}
