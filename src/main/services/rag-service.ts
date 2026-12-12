import type {
  AiChatContextDocument,
  AiMessageCitation,
  AiResearchSkillId,
  RagChunkRect,
  TokenUsageDelta
} from '../../shared/contracts'
import {
  buildSafeFtsQuery,
  isSummaryOrOverviewIntent,
  scoreQuoteMatch,
  tokenizeForRag
} from '../../shared/rag-tokens'
import type { LibraryDatabase, StoredRagChunk } from './database'
import { normalizeTranslationBaseUrl } from './translation-credentials'
import type { UsageService } from './usage-service'

export interface RagEmbeddingConfig {
  baseUrl: string
  apiKey: string | null
  model: string
  signal: AbortSignal
}

export interface RetrieveRagEvidenceOptions {
  contexts: readonly AiChatContextDocument[]
  query: string
  quoteText?: string
  mode: 'chat' | 'skill' | 'explain'
  skillId?: AiResearchSkillId
  targetLanguage: string
  embeddingConfig?: RagEmbeddingConfig
}

function unwrapEmphasisAroundQuotes(text: string): string {
  return text
    .replace(
      /(\*\*|__)(“[^”\n]{2,600}”|"[^"\n]{2,600}")\1([ \t]*\[(?:R?\d+(?:\s*[,，、;]\s*R?\d+)*)\])/gi,
      '$2$3'
    )
    .replace(
      /(?<!\*)\*(“[^”\n]{2,600}”|"[^"\n]{2,600}")\*(?!\*)([ \t]*\[(?:R?\d+(?:\s*[,，、;]\s*R?\d+)*)\])/gi,
      '$1$2'
    )
    .replace(
      /(“|")(\*\*|__|\*)([^*"”\n]{2,600})\2(”|")([ \t]*\[(?:R?\d+(?:\s*[,，、;]\s*R?\d+)*)\])/gi,
      '$1$3$4$5'
    )
}

function isRangeCovered(index: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  for (const [start, end] of ranges) {
    if (index >= start && index < end) return true
  }
  return false
}

const REFERENCE_SECTION_RE = /^(?:\d+\.?\s*)?(?:references|bibliography|works cited|参考文献)\b/i

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i += 1) {
    const va = a[i]
    const vb = b[i]
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom > 0 ? dot / denom : 0
}

function addRrfScore(scores: Map<string, number>, chunkId: string, rank: number, weight: number): void {
  const increment = weight / (50 + rank)
  scores.set(chunkId, (scores.get(chunkId) ?? 0) + increment)
}

function splitLongTextIntoChunks(text: string, maxChars = 650): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]
  const paragraphs = clean
    .split(/\n{2,}|\n/)
    .map(p => p.trim())
    .filter(Boolean)
  const out: string[] = []
  let buffer = ''
  const flush = (): void => {
    if (buffer.trim()) {
      out.push(buffer.trim())
      buffer = ''
    }
  }
  for (const para of paragraphs) {
    if (para.length > maxChars) {
      flush()
      const sentences = para.split(/(?<=[.!?。！？])\s+/)
      for (const sent of sentences) {
        if (!sent.trim()) continue
        if (buffer.length > 0 && buffer.length + 1 + sent.length > maxChars) {
          flush()
        }
        buffer = buffer ? `${buffer} ${sent.trim()}` : sent.trim()
      }
      flush()
    } else {
      if (buffer.length > 0 && buffer.length + 1 + para.length > maxChars) {
        flush()
      }
      buffer = buffer ? `${buffer}\n${para}` : para
    }
  }
  flush()
  return out
}

function synthesizeFallbackChunks(ctx: AiChatContextDocument, ctxIndex: number): StoredRagChunk[] {
  const raw = ctx.excerpt?.trim()
  if (!raw) return []
  const pageSections: Array<{ pageNumber: number; text: string }> = []
  const headerRe = /(?:^|\n)\[第\s*(\d+)\s*页\]\s*\n?/g
  let lastIdx = 0
  let currentPage = ctx.pageNumber ?? 1
  let match: RegExpExecArray | null
  let foundHeader = false

  while ((match = headerRe.exec(raw)) !== null) {
    foundHeader = true
    if (match.index > lastIdx) {
      const slice = raw.slice(lastIdx, match.index).trim()
      if (slice) pageSections.push({ pageNumber: currentPage, text: slice })
    }
    const parsedPage = Number.parseInt(match[1], 10)
    if (Number.isInteger(parsedPage) && parsedPage >= 1) {
      currentPage = parsedPage
    }
    lastIdx = headerRe.lastIndex
  }
  if (lastIdx < raw.length) {
    const tail = raw.slice(lastIdx).trim()
    if (tail) pageSections.push({ pageNumber: currentPage, text: tail })
  }
  if (!foundHeader && pageSections.length === 0) {
    pageSections.push({ pageNumber: ctx.pageNumber ?? 1, text: raw })
  }

  const now = new Date().toISOString()
  const out: StoredRagChunk[] = []
  let order = 0
  for (const section of pageSections) {
    const parts = splitLongTextIntoChunks(section.text, 650)
    for (const part of parts) {
      out.push({
        chunkId: `fallback-${ctxIndex}-p${section.pageNumber}-${order}`,
        documentId: ctx.documentId,
        pageNumber: section.pageNumber,
        chunkOrder: order,
        blockKey: '',
        sectionKind: 'paragraph',
        sectionHeading: '',
        text: part,
        searchTokens: '',
        sentenceIds: [],
        rects: [],
        sourceHash: '0000000000000000',
        updatedAt: now
      })
      order += 1
    }
  }
  return out
}

function selectStructuralSampleChunks(
  chunks: readonly StoredRagChunk[],
  wantReferences: boolean,
  targetCount: number
): StoredRagChunk[] {
  const candidates = chunks.filter(chunk => {
    if (!wantReferences && REFERENCE_SECTION_RE.test(chunk.sectionHeading)) return false
    return chunk.text.trim().length > 0
  })
  const pool = candidates.length > 0 ? candidates : chunks
  if (pool.length <= targetCount) return [...pool]

  const picked = new Map<string, StoredRagChunk>()
  const addChunk = (chunk: StoredRagChunk | undefined): void => {
    if (!chunk || picked.size >= targetCount) return
    picked.set(chunk.chunkId, chunk)
  }

  // 1. 前两页核心摘要与引言优先覆盖
  for (const chunk of pool) {
    if (chunk.pageNumber <= 2) {
      addChunk(chunk)
      if (picked.size >= Math.min(6, Math.ceil(targetCount * 0.35))) break
    }
  }

  // 2. 末页结论/讨论覆盖
  const maxPage = pool[pool.length - 1]?.pageNumber ?? 1
  for (let i = pool.length - 1; i >= 0; i -= 1) {
    if (pool[i].pageNumber >= Math.max(1, maxPage - 1)) {
      addChunk(pool[i])
      if (picked.size >= Math.min(10, Math.ceil(targetCount * 0.55))) break
    }
  }

  // 3. 优先保留不同章节小节起始段，再按全篇等距抽样填满
  let prevHeading = ''
  for (const chunk of pool) {
    if (picked.size >= targetCount) break
    if (chunk.sectionHeading && chunk.sectionHeading !== prevHeading) {
      prevHeading = chunk.sectionHeading
      addChunk(chunk)
    }
  }

  if (picked.size < targetCount) {
    const remaining = pool.filter(c => !picked.has(c.chunkId))
    const need = targetCount - picked.size
    for (let i = 0; i < need && remaining.length > 0; i += 1) {
      const idx = need === 1 ? 0 : Math.min(remaining.length - 1, Math.round((i * (remaining.length - 1)) / (need - 1)))
      addChunk(remaining[idx])
    }
  }

  return Array.from(picked.values())
}

/**
 * 本地 SQLite 混合 RAG 检索与可核验引用解析服务（F03 路线 A）。
 * 结合 SQLite FTS5 BM25、`translation_cache` 跨语言桥接、选中句锚点与可选 OpenAI Embeddings 重排，
 * 并确保每条证据精确绑定原文页码、句 ID 与物理坐标。
 */
export class RagService {
  private readonly database: LibraryDatabase
  private readonly fetchImpl: typeof fetch
  private readonly usageService?: UsageService

  constructor(options: { database: LibraryDatabase; fetchImpl?: typeof fetch; usageService?: UsageService }) {
    this.database = options.database
    this.fetchImpl = options.fetchImpl ?? fetch
    this.usageService = options.usageService
  }

  private buildTranslationMap(documentId: string, targetLanguage: string): Map<string, string> {
    const map = new Map<string, string>()
    try {
      const pages = this.database.listDocumentTranslations(documentId, targetLanguage)
      for (const page of pages) {
        for (const item of page.items) {
          if (item.translatedText.trim()) {
            map.set(`${page.pageNumber}:${item.blockId}`, item.translatedText.trim())
          }
        }
      }
    } catch {
      // 文档尚未缓存译文或不在库中时忽略
    }
    return map
  }

  private async requestEmbeddings(
    config: RagEmbeddingConfig,
    inputs: readonly string[]
  ): Promise<number[][] | null> {
    if (!config.model.trim() || inputs.length === 0) return null
    if (config.signal.aborted) return null

    const controller = new AbortController()
    const onParentAbort = (): void => controller.abort()
    config.signal.addEventListener('abort', onParentAbort, { once: true })
    const timer = setTimeout(() => controller.abort(new Error('EMBEDDING_TIMEOUT')), 8000)

    try {
      const endpoint = `${normalizeTranslationBaseUrl(config.baseUrl)}/embeddings`
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (config.apiKey) {
        headers.Authorization = `Bearer ${config.apiKey}`
      }
      const response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify({
          model: config.model.trim(),
          input: inputs
        })
      })
      if (!response.ok) return null
      const payload = (await response.json()) as {
        data?: Array<{ index?: number; embedding?: unknown }>
        usage?: { prompt_tokens?: number; total_tokens?: number }
      }
      if (!Array.isArray(payload.data) || payload.data.length === 0) return null

      if (payload.usage && this.usageService) {
        const promptTokens = Number.isFinite(payload.usage.prompt_tokens)
          ? Math.max(0, Math.trunc(payload.usage.prompt_tokens!))
          : 0
        const totalTokens = Number.isFinite(payload.usage.total_tokens)
          ? Math.max(promptTokens, Math.trunc(payload.usage.total_tokens!))
          : promptTokens
        const usageDelta: TokenUsageDelta | undefined =
          totalTokens > 0 ? { promptTokens, completionTokens: 0, totalTokens } : undefined
        this.usageService.recordUsage({ usage: usageDelta, apiRequests: 1 })
      } else if (this.usageService) {
        this.usageService.recordUsage({ apiRequests: 1 })
      }

      const sorted = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      const vectors: number[][] = []
      for (const entry of sorted) {
        if (!Array.isArray(entry.embedding)) return null
        const vec = entry.embedding.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        if (vec.length === 0) return null
        vectors.push(vec)
      }
      return vectors.length === inputs.length ? vectors : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      config.signal.removeEventListener('abort', onParentAbort)
    }
  }

  private async scoreWithOptionalEmbeddings(
    documentId: string,
    query: string,
    chunks: readonly StoredRagChunk[],
    candidateOrder: readonly string[],
    embeddingConfig?: RagEmbeddingConfig
  ): Promise<Map<string, number> | null> {
    const embModel = embeddingConfig?.model.trim() ?? ''
    if (!embeddingConfig || !embModel || !query.trim() || chunks.length === 0) return null

    const chunkById = new Map(chunks.map(c => [c.chunkId, c]))
    const cached = this.database.listDocumentRagEmbeddings(documentId, embModel)

    // 优先为候选切片 + 均匀抽样切片按需生成并持久化向量
    const targetIds: string[] = []
    const seen = new Set<string>()
    for (const cid of candidateOrder) {
      if (!seen.has(cid) && chunkById.has(cid)) {
        seen.add(cid)
        targetIds.push(cid)
      }
      if (targetIds.length >= 48) break
    }
    if (targetIds.length < 48) {
      for (const chunk of chunks) {
        if (seen.has(chunk.chunkId)) continue
        seen.add(chunk.chunkId)
        targetIds.push(chunk.chunkId)
        if (targetIds.length >= 48) break
      }
    }

    const uncached = targetIds
      .map(id => chunkById.get(id)!)
      .filter(chunk => {
        const entry = cached.get(chunk.chunkId)
        return !entry || entry.sourceHash !== chunk.sourceHash
      })

    const queryVectors = await this.requestEmbeddings(embeddingConfig, [query.trim().slice(0, 2000)])
    if (!queryVectors || queryVectors.length === 0) return null
    const queryVec = queryVectors[0]

    for (let i = 0; i < uncached.length; i += 24) {
      if (embeddingConfig.signal.aborted) break
      const batch = uncached.slice(i, i + 24)
      const batchVectors = await this.requestEmbeddings(
        embeddingConfig,
        batch.map(c => `${c.sectionHeading ? `${c.sectionHeading}: ` : ''}${c.text}`.slice(0, 2400))
      )
      if (!batchVectors) break
      const toStore: Array<{ chunkId: string; sourceHash: string; vector: number[] }> = []
      batch.forEach((chunk, idx) => {
        const vec = batchVectors[idx]
        if (vec) {
          cached.set(chunk.chunkId, { sourceHash: chunk.sourceHash, vector: vec })
          toStore.push({ chunkId: chunk.chunkId, sourceHash: chunk.sourceHash, vector: vec })
        }
      })
      if (toStore.length > 0) {
        this.database.upsertDocumentRagEmbeddings(documentId, embModel, toStore)
      }
    }

    const similarity = new Map<string, number>()
    for (const chunk of chunks) {
      const entry = cached.get(chunk.chunkId)
      if (!entry || entry.sourceHash !== chunk.sourceHash) continue
      const sim = cosineSimilarity(queryVec, entry.vector)
      if (Number.isFinite(sim)) similarity.set(chunk.chunkId, sim)
    }
    return similarity.size > 0 ? similarity : null
  }

  async retrieveEvidence(options: RetrieveRagEvidenceOptions): Promise<AiMessageCitation[]> {
    const { contexts, query, quoteText, mode, targetLanguage, embeddingConfig } = options
    if (contexts.length === 0) return []

    const isOverview = mode === 'skill' || isSummaryOrOverviewIntent(query)
    const maxPerDoc = mode === 'explain' ? 6 : contexts.length > 1 ? 8 : isOverview ? 18 : 14
    const maxTotalItems = mode === 'explain' ? 6 : 22
    const charBudget = mode === 'explain' ? 4200 : isOverview ? 13500 : 11500
    const combinedQuery = `${quoteText ?? ''} ${query}`.trim()
    const queryTokens = Array.from(new Set(tokenizeForRag(combinedQuery)))
    const wantReferences = /reference|bibliography|citation|文献|引用|参考文献/i.test(query)

    type RankedEntry = {
      chunk: StoredRagChunk
      documentTitle: string
      paneLabel?: string
      score: number
      anchorBoost: number
    }

    const allSelected: RankedEntry[] = []
    const globalSeenKeys = new Set<string>()

    for (let ctxIdx = 0; ctxIdx < contexts.length; ctxIdx += 1) {
      const ctx = contexts[ctxIdx]
      let storedChunks: StoredRagChunk[] = []
      try {
        storedChunks = this.database.listDocumentRagChunks(ctx.documentId)
      } catch {
        storedChunks = []
      }

      const usingFallback = storedChunks.length === 0
      const chunks = usingFallback ? synthesizeFallbackChunks(ctx, ctxIdx) : storedChunks
      if (chunks.length === 0) continue

      const chunkById = new Map(chunks.map(c => [c.chunkId, c]))
      const rrfScores = new Map<string, number>()
      const anchorBoostById = new Map<string, number>()
      const translationsMap = this.buildTranslationMap(ctx.documentId, targetLanguage)

      // 信号 1：SQLite FTS5 BM25
      if (!usingFallback) {
        const ftsQuery = buildSafeFtsQuery(combinedQuery)
        if (ftsQuery) {
          const ftsHits = this.database.searchDocumentRagFts(ctx.documentId, ftsQuery, 32)
          ftsHits.forEach((hit, rank) => {
            addRrfScore(rrfScores, hit.chunkId, rank + 1, 1.0)
          })
        }
      } else if (queryTokens.length > 0) {
        const lexicalRanked = chunks
          .map(chunk => {
            const cTokens = new Set(tokenizeForRag(chunk.text))
            let hits = 0
            for (const t of queryTokens) {
              if (cTokens.has(t)) hits += 1
            }
            return { chunkId: chunk.chunkId, hits }
          })
          .filter(x => x.hits > 0)
          .sort((a, b) => b.hits - a.hits)
        lexicalRanked.slice(0, 24).forEach((item, rank) => {
          addRrfScore(rrfScores, item.chunkId, rank + 1, 1.0)
        })
      }

      // 信号 2：已缓存中文译文的跨语言桥接匹配
      if (translationsMap.size > 0 && queryTokens.length > 0) {
        const transRanked = chunks
          .map(chunk => {
            const translated = translationsMap.get(`${chunk.pageNumber}:${chunk.blockKey}`)
            if (!translated) return { chunkId: chunk.chunkId, hits: 0 }
            const tTokens = new Set(tokenizeForRag(translated))
            let hits = 0
            for (const t of queryTokens) {
              if (tTokens.has(t)) hits += 1
            }
            return { chunkId: chunk.chunkId, hits }
          })
          .filter(x => x.hits > 0)
          .sort((a, b) => b.hits - a.hits)
        transRanked.slice(0, 24).forEach((item, rank) => {
          addRrfScore(rrfScores, item.chunkId, rank + 1, 0.92)
        })
      }

      // 信号 3：用户划选原文句子锚点 + 上下文相邻切片固定
      if (quoteText?.trim()) {
        const anchorCandidates = chunks
          .map((chunk, idx) => {
            const translated = translationsMap.get(`${chunk.pageNumber}:${chunk.blockKey}`) ?? ''
            const s1 = scoreQuoteMatch(quoteText, chunk.text)
            const s2 = translated ? scoreQuoteMatch(quoteText, translated) : 0
            let score = Math.max(s1, s2)
            if (ctx.pageNumber && chunk.pageNumber === ctx.pageNumber && score > 0) {
              score += 0.15
            }
            return { chunk, idx, score }
          })
          .filter(item => item.score >= 0.4)
          .sort((a, b) => b.score - a.score)

        const topAnchor = anchorCandidates[0]
        if (topAnchor) {
          anchorBoostById.set(topAnchor.chunk.chunkId, 100)
          addRrfScore(rrfScores, topAnchor.chunk.chunkId, 1, 2.0)
          const prev = chunks[topAnchor.idx - 1]
          const next = chunks[topAnchor.idx + 1]
          if (prev && prev.pageNumber === topAnchor.chunk.pageNumber) {
            anchorBoostById.set(prev.chunkId, Math.max(anchorBoostById.get(prev.chunkId) ?? 0, 50))
            addRrfScore(rrfScores, prev.chunkId, 2, 1.2)
          }
          if (next && next.pageNumber === topAnchor.chunk.pageNumber) {
            anchorBoostById.set(next.chunkId, Math.max(anchorBoostById.get(next.chunkId) ?? 0, 50))
            addRrfScore(rrfScores, next.chunkId, 3, 1.2)
          }
        }
      }

      // 若提问聚焦当前正在阅读的页码，给予轻量页码加权
      if (ctx.pageNumber && !isOverview) {
        for (const chunk of chunks) {
          if (chunk.pageNumber === ctx.pageNumber) {
            addRrfScore(rrfScores, chunk.chunkId, 12, 0.45)
          }
        }
      }

      // 信号 4：可选 OpenAI Embeddings 语义重排
      if (!usingFallback && embeddingConfig?.model.trim()) {
        const currentRankedIds = Array.from(rrfScores.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([cid]) => cid)
        const simMap = await this.scoreWithOptionalEmbeddings(
          ctx.documentId,
          combinedQuery || ctx.title,
          chunks,
          currentRankedIds,
          embeddingConfig
        )
        if (simMap) {
          const embRanked = Array.from(simMap.entries()).sort((a, b) => b[1] - a[1])
          embRanked.slice(0, 24).forEach(([cid], rank) => {
            addRrfScore(rrfScores, cid, rank + 1, 1.15)
          })
        }
      }

      // 信号 5：整篇总结 / Skill 任务补充首-中-尾结构化代表片段
      const chosenIds = new Set<string>()
      if (isOverview) {
        const structural = selectStructuralSampleChunks(
          chunks,
          wantReferences,
          Math.max(4, Math.ceil(maxPerDoc * 0.65))
        )
        for (const sChunk of structural) {
          chosenIds.add(sChunk.chunkId)
          if (!rrfScores.has(sChunk.chunkId)) {
            addRrfScore(rrfScores, sChunk.chunkId, 20, 0.5)
          }
        }
      }

      const rankedIds = Array.from(rrfScores.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([cid]) => cid)
      for (const cid of rankedIds) {
        if (chosenIds.size >= maxPerDoc) break
        const c = chunkById.get(cid)
        if (!c) continue
        if (!wantReferences && REFERENCE_SECTION_RE.test(c.sectionHeading) && (anchorBoostById.get(cid) ?? 0) === 0) {
          continue
        }
        chosenIds.add(cid)
      }

      // 若仍无命中（例如纯中文宽泛提问且无缓存译文），补齐当前页及前序页面片段确保有可核验依据
      if (chosenIds.size === 0) {
        const pagePreferred = ctx.pageNumber
          ? chunks.filter(c => c.pageNumber === ctx.pageNumber)
          : []
        const fillPool = pagePreferred.length > 0 ? pagePreferred : chunks
        for (const c of fillPool.slice(0, maxPerDoc)) {
          chosenIds.add(c.chunkId)
        }
      }

      const docEntries: RankedEntry[] = Array.from(chosenIds)
        .map(cid => chunkById.get(cid))
        .filter((c): c is StoredRagChunk => Boolean(c))
        .map(chunk => ({
          chunk,
          documentTitle: ctx.title,
          paneLabel: ctx.paneLabel,
          score: rrfScores.get(chunk.chunkId) ?? 0,
          anchorBoost: anchorBoostById.get(chunk.chunkId) ?? 0
        }))

      if (isOverview) {
        docEntries.sort(
          (a, b) =>
            b.anchorBoost - a.anchorBoost ||
            a.chunk.pageNumber - b.chunk.pageNumber ||
            a.chunk.chunkOrder - b.chunk.chunkOrder
        )
      } else {
        docEntries.sort(
          (a, b) =>
            b.anchorBoost - a.anchorBoost ||
            b.score - a.score ||
            a.chunk.pageNumber - b.chunk.pageNumber
        )
      }

      for (const entry of docEntries) {
        const dedupeKey = usingFallback
          ? `${ctx.documentId}::ctx${ctxIdx}::${entry.chunk.chunkId}`
          : `${ctx.documentId}::${entry.chunk.chunkId}`
        if (globalSeenKeys.has(dedupeKey)) continue
        globalSeenKeys.add(dedupeKey)
        allSelected.push(entry)
      }
    }

    const finalEntries: RankedEntry[] = []
    let usedChars = 0
    for (const entry of allSelected) {
      if (finalEntries.length >= maxTotalItems) break
      const textLen = entry.chunk.text.length
      if (finalEntries.length > 0 && usedChars + textLen > charBudget) continue
      usedChars += textLen
      finalEntries.push(entry)
    }

    return finalEntries.map((entry, idx) => ({
      refId: `R${idx + 1}`,
      index: idx + 1,
      documentId: entry.chunk.documentId,
      documentTitle: entry.documentTitle,
      ...(entry.paneLabel ? { paneLabel: entry.paneLabel } : {}),
      pageNumber: entry.chunk.pageNumber,
      blockKey: entry.chunk.blockKey,
      ...(entry.chunk.sectionHeading ? { sectionHeading: entry.chunk.sectionHeading } : {}),
      quoteText: entry.chunk.text,
      sentenceIds: [...entry.chunk.sentenceIds],
      rects: entry.chunk.rects.map((r): RagChunkRect => ({ ...r }))
    }))
  }

  buildGroundedPromptInstructions(hasQuoteText: boolean, targetLanguageLabel = '简体中文'): string {
    const lines = [
      'Grounding, language, and citation rules (MANDATORY):',
      `- Output language: Unless the user explicitly requests another language in their prompt, write the ENTIRE reply strictly in ${targetLanguageLabel}. Keep proper nouns, system/model/algorithm/protocol names, technical acronyms (e.g., RDMA, FAA, SQL, DRAM), variable/code identifiers, and mathematical symbols in their original form, and translate any quoted paper phrases into ${targetLanguageLabel}.`,
      '- Ground claims in the numbered source passages [R1], [R2], ... provided below.',
      '- Format 1 — Direct verbatim translation quote: When your sentence quotes exact wording/phrases directly from a source passage, translate the quoted phrase naturally into the target language (preserving proper nouns/acronyms/symbols), wrap it in double quotes, and place the evidence ID immediately after the closing quote as "translated phrase"[R1] or “译文短语”[R1] (Example: B 入队时 wq 为空，B 就是“第一个等待者”[R1] → 触发预取). The UI automatically hides the [R#] attached to the quote, shows the original English text on hover, and scrolls/zooms to the source on click. Do NOT append a duplicate standalone [R#] for that same quote.',
      '- Format 2 — Paraphrased / synthesized / inferred reference: When a sentence summarizes, explains, or draws from a source passage without directly quoting a phrase, place a standalone [R#] immediately before the sentence/clause punctuation (Example: 记录局部图和事务局部图共用这一结构[R1]。). The UI renders that standalone [R#] as an inline jump icon (↖) with an original-text hover preview.',
      '- Distinguish these two formats cleanly and never fabricate citation IDs outside the provided [R1]..[Rn] list; if evidence is absent from the retrieved passages, state that explicitly.'
    ]
    if (hasQuoteText) {
      lines.push(
        `- The user highlighted a specific passage. Explain it strictly in ${targetLanguageLabel} (preserving proper nouns/symbols), using “translated quote”[R#] for direct quotes and standalone [R#] at clause/sentence ends for paraphrased context.`
      )
    }
    return lines.join('\n')
  }

  formatEvidencePromptBlock(evidences: readonly AiMessageCitation[]): string {
    return evidences
      .map(ev => {
        const panePart = ev.paneLabel ? `[${ev.paneLabel}] ` : ''
        const headingPart = ev.sectionHeading ? ` · ${ev.sectionHeading}` : ''
        return `[${ev.refId}] (${panePart}${ev.documentTitle} · P.${ev.pageNumber}${headingPart})\n${ev.quoteText}`
      })
      .join('\n\n')
  }

  resolveFinalCitations(options: {
    answerText: string
    candidateEvidences: readonly AiMessageCitation[]
    contexts: readonly AiChatContextDocument[]
    targetLanguage: string
  }): AiMessageCitation[] {
    const { answerText, candidateEvidences, contexts, targetLanguage } = options
    if (!answerText.trim()) return []

    const byRefId = new Map(candidateEvidences.map(ev => [ev.refId.toUpperCase(), ev]))
    const byIndex = new Map(candidateEvidences.map(ev => [ev.index, ev]))
    const keptByKey = new Map<string, AiMessageCitation>()
    const keyForCitation = (ev: AiMessageCitation): string =>
      `${ev.refId}::${ev.documentId}::${ev.pageNumber}::${ev.blockKey}`
    const addKept = (ev: AiMessageCitation): AiMessageCitation => {
      const k = keyForCitation(ev)
      let existing = keptByKey.get(k)
      if (!existing) {
        existing = { ...ev, ...(ev.matchedQuotes ? { matchedQuotes: [...ev.matchedQuotes] } : {}) }
        keptByKey.set(k, existing)
      }
      return existing
    }
    const recordMatchedQuote = (ev: AiMessageCitation, quote: string): void => {
      const stored = addKept(ev)
      const existing = stored.matchedQuotes ?? []
      if (!existing.includes(quote) && existing.length < 12) {
        stored.matchedQuotes = [...existing, quote]
      }
    }

    const strippedCode = unwrapEmphasisAroundQuotes(
      answerText
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\n]+`/g, ' ')
    )
    const consumedBoundQuoteRanges: Array<[number, number]> = []

    // 1. 第一轮：显式绑定直引（如 "translated"[R1] / “第一个等待者”[R1]），跨语种且无译文缓存时也能直接绑定原文并写入 matchedQuotes
    const boundExplicitRe = /(?:"([^"\n]{2,600})"|“([^”\n]{2,600})”)[ \t]*\[R(\d+(?:\s*[,，、;]\s*R?\d+)*)\]/gi
    let hasExplicit = false
    let boundMatch: RegExpExecArray | null
    while ((boundMatch = boundExplicitRe.exec(strippedCode)) !== null) {
      hasExplicit = true
      const inner = (boundMatch[1] ?? boundMatch[2] ?? '').trim()
      const nums = boundMatch[3].match(/\d+/g) ?? []
      const resolved = nums
        .map(raw => byRefId.get(`R${raw}`))
        .filter((item): item is AiMessageCitation => Boolean(item))
      if (resolved.length > 0 && resolved.length === nums.length) {
        consumedBoundQuoteRanges.push([boundMatch.index, boundMatch.index + boundMatch[0].length])
        if (inner) {
          recordMatchedQuote(resolved[0], inner)
        }
        for (let i = 1; i < resolved.length; i += 1) {
          addKept(resolved[i])
        }
      }
    }

    // 2. 第二轮：提取全部显式 [R1] / [R1, R2] 引用标记（包含独立参考标记与跨句标注）
    const explicitRe = /\[R(\d+(?:\s*[,，、;]\s*R?\d+)*)\]/gi
    let explicitMatch: RegExpExecArray | null
    while ((explicitMatch = explicitRe.exec(strippedCode)) !== null) {
      hasExplicit = true
      const nums = explicitMatch[1].match(/\d+/g) ?? []
      for (const rawNum of nums) {
        const refKey = `R${rawNum}`
        const hit = byRefId.get(refKey)
        if (hit) addKept(hit)
      }
    }

    // 3. 第三轮：未输出 [R#] 而是输出数字角标 [1] 时的兼容映射（含 "..."[1] 与独立 [1]）
    if (!hasExplicit && candidateEvidences.length > 0) {
      const boundNumericRe = /(?:"([^"\n]{2,600})"|“([^”\n]{2,600})”)[ \t]*\[(\d+(?:\s*[,，、;]\s*\d+)*)\]/g
      let boundNumMatch: RegExpExecArray | null
      while ((boundNumMatch = boundNumericRe.exec(strippedCode)) !== null) {
        const inner = (boundNumMatch[1] ?? boundNumMatch[2] ?? '').trim()
        const nums = (boundNumMatch[3].match(/\d+/g) ?? []).map(n => Number.parseInt(n, 10))
        const resolved = nums
          .map(n => byIndex.get(n))
          .filter((item): item is AiMessageCitation => Boolean(item))
        if (resolved.length > 0 && resolved.length === nums.length) {
          consumedBoundQuoteRanges.push([boundNumMatch.index, boundNumMatch.index + boundNumMatch[0].length])
          if (inner) {
            recordMatchedQuote(resolved[0], inner)
          }
          for (let i = 1; i < resolved.length; i += 1) {
            addKept(resolved[i])
          }
        }
      }

      const numericRe = /\[(\d+(?:\s*[,，、;]\s*\d+)*)\]/g
      let numericMatch: RegExpExecArray | null
      while ((numericMatch = numericRe.exec(strippedCode)) !== null) {
        const nums = (numericMatch[1].match(/\d+/g) ?? []).map(n => Number.parseInt(n, 10))
        if (nums.length > 0 && nums.every(n => byIndex.has(n))) {
          for (const n of nums) {
            const hit = byIndex.get(n)
            if (hit) addKept(hit)
          }
        }
      }
    }

    // 4. 第四轮：校验回复中未绑定 [R#] 的裸双引号 "..." / “...” 原文/译文摘录，绑定到对应的证据或全文索引块
    const transMaps = new Map<string, Map<string, string>>()
    const getTransMap = (docId: string): Map<string, string> => {
      let cached = transMaps.get(docId)
      if (!cached) {
        cached = this.buildTranslationMap(docId, targetLanguage)
        transMaps.set(docId, cached)
      }
      return cached
    }

    const quoteRe = /"([^"\n]{6,600})"|“([^”\n]{6,600})”/g
    let quoteMatch: RegExpExecArray | null
    let extraIdx = 0
    while ((quoteMatch = quoteRe.exec(strippedCode)) !== null) {
      if (isRangeCovered(quoteMatch.index, consumedBoundQuoteRanges)) continue
      const inner = (quoteMatch[1] ?? quoteMatch[2] ?? '').trim()
      if (!inner) continue

      const scoreAgainstEvidence = (ev: AiMessageCitation): number => {
        const directScore = scoreQuoteMatch(inner, ev.quoteText)
        const transText = getTransMap(ev.documentId).get(`${ev.pageNumber}:${ev.blockKey}`) ?? ''
        const transScore = transText ? scoreQuoteMatch(inner, transText) : 0
        return Math.max(directScore, transScore)
      }

      let matchedExisting: AiMessageCitation | null = null
      let matchedExistingScore = 0
      for (const existing of keptByKey.values()) {
        const score = scoreAgainstEvidence(existing)
        if (score >= 0.55 && score > matchedExistingScore) {
          matchedExistingScore = score
          matchedExisting = existing
        }
      }
      if (matchedExisting) {
        recordMatchedQuote(matchedExisting, inner)
        continue
      }

      let bestCandidate: AiMessageCitation | null = null
      let bestScore = 0
      for (const ev of candidateEvidences) {
        const s = scoreAgainstEvidence(ev)
        if (s > bestScore) {
          bestScore = s
          bestCandidate = ev
        }
      }
      if (bestCandidate && bestScore >= 0.55) {
        recordMatchedQuote(bestCandidate, inner)
        continue
      }

      // 兜底：若引用句未进入候选集（如多轮历史或直接逐句引用），反查该文献 FTS 索引
      const ftsQuery = buildSafeFtsQuery(inner)
      if (!ftsQuery) continue
      let bestChunkMatch: { chunk: StoredRagChunk; title: string; paneLabel?: string; score: number } | null = null
      const seenDocIds = new Set<string>()
      for (const ctx of contexts) {
        if (seenDocIds.has(ctx.documentId)) continue
        seenDocIds.add(ctx.documentId)
        const hits = this.database.searchDocumentRagFts(ctx.documentId, ftsQuery, 8)
        if (hits.length === 0) continue
        const allDocChunks = this.database.listDocumentRagChunks(ctx.documentId)
        const byId = new Map(allDocChunks.map(c => [c.chunkId, c]))
        const transMap = getTransMap(ctx.documentId)
        for (const h of hits) {
          const ch = byId.get(h.chunkId)
          if (!ch) continue
          const sOrig = scoreQuoteMatch(inner, ch.text)
          const tr = transMap.get(`${ch.pageNumber}:${ch.blockKey}`) ?? ''
          const sTr = tr ? scoreQuoteMatch(inner, tr) : 0
          const score = Math.max(sOrig, sTr)
          if (score >= 0.62 && (!bestChunkMatch || score > bestChunkMatch.score)) {
            bestChunkMatch = {
              chunk: ch,
              title: ctx.title,
              paneLabel: ctx.paneLabel,
              score
            }
          }
        }
      }
      if (bestChunkMatch) {
        extraIdx += 1
        addKept({
          refId: `Q${extraIdx}`,
          index: 0,
          documentId: bestChunkMatch.chunk.documentId,
          documentTitle: bestChunkMatch.title,
          ...(bestChunkMatch.paneLabel ? { paneLabel: bestChunkMatch.paneLabel } : {}),
          pageNumber: bestChunkMatch.chunk.pageNumber,
          blockKey: bestChunkMatch.chunk.blockKey,
          ...(bestChunkMatch.chunk.sectionHeading
            ? { sectionHeading: bestChunkMatch.chunk.sectionHeading }
            : {}),
          quoteText: bestChunkMatch.chunk.text,
          matchedQuotes: [inner],
          sentenceIds: [...bestChunkMatch.chunk.sentenceIds],
          rects: bestChunkMatch.chunk.rects.map(r => ({ ...r }))
        })
      }
    }

    const result = Array.from(keptByKey.values())
    result.sort((a, b) => {
      if (a.index > 0 && b.index > 0) return a.index - b.index
      if (a.index > 0) return -1
      if (b.index > 0) return 1
      return a.refId.localeCompare(b.refId)
    })
    return result
  }
}
