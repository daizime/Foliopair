import { DATABASE_VERSION } from '../../src/main/services/database/migrations'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import type { AiMessageCitation } from '../../src/shared/contracts'
import { buildSafeFtsQuery, scoreQuoteMatch, tokenizeForRag } from '../../src/shared/rag-tokens'
import { LibraryDatabase } from '../../src/main/services/database'
import { RagService } from '../../src/main/services/rag-service'
import { TranslationService, type SafeStorageAdapter } from '../../src/main/services/translation-service'
import type { AnalyzedBlock, AnalyzedSentence, PageLayoutResult } from '../../src/renderer/src/features/reader/layout-analysis'
import { buildCitationActiveLink, resolveCitationFocusTarget } from '../../src/renderer/src/features/study/citation-focus'
import {
  normalizeInlineQuoteMarkers,
  parseInlineCitationsAndQuotes
} from '../../src/renderer/src/features/study/citation-inline'
import { extractRagChunksFromPageLayout, selectPagesToIndex } from '../../src/renderer/src/features/study/rag-indexer'

const fakeSafeStorage: SafeStorageAdapter = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: value => Buffer.from(value, 'utf8'),
  decryptString: payload => payload.toString('utf8')
}

function insertSyntheticDoc(db: LibraryDatabase, title = 'Synthetic Paper on Distributed Locks', seed = 'a'): string {
  const id = randomUUID()
  db.insertDocument({
    id,
    sha256: createHash('sha256').update(`${seed}:${id}`).digest('hex'),
    originalFilename: 'synthetic-paper.pdf',
    displayTitle: title,
    storedFilename: `${id}.pdf`,
    byteSize: 2048,
    pageCount: 4,
    importedAt: new Date().toISOString()
  })
  return id
}

function makeSyntheticLayout(pageNumber: number): PageLayoutResult {
  // 合成版面数据：供 RAG 切片与引文聚焦单元测试验证
  const makeSentence = (
    id: string,
    order: number,
    blockId: string,
    blockKind: AnalyzedSentence['blockKind'],
    text: string,
    y: number
  ): AnalyzedSentence => {
    const rect = { x: 48, y, width: 420, height: 14 }
    return {
      id,
      pageNumber,
      order,
      blockId,
      blockKind,
      columnIndex: 0,
      text,
      rects: [rect],
      displayRects: [rect],
      bounds: rect,
      displayBounds: rect,
      fragments: [{ pageNumber, columnIndex: 0, rect, displayRect: rect, textSlice: text }],
      crossColumn: false
    }
  }

  const sHeading = makeSentence(
    `p${pageNumber}-s001`,
    1,
    `p${pageNumber}-b1`,
    'heading',
    pageNumber === 1 ? '1. Introduction' : '2. Piggybacked READ Design',
    720
  )
  const s1 = makeSentence(
    `p${pageNumber}-s002`,
    2,
    `p${pageNumber}-b2`,
    'paragraph',
    pageNumber === 1
      ? 'Centralized lock managers suffer under contention across RDMA fabrics.'
      : 'To hide network latency, DecLock piggybacks a READ on FAA to obtain the full queue.',
    690
  )
  const s2 = makeSentence(
    `p${pageNumber}-s003`,
    3,
    `p${pageNumber}-b2`,
    'paragraph',
    pageNumber === 1
      ? 'We propose a decentralized queue-notify protocol with bounded wait overhead.'
      : 'If the returned qsize equals 1 after release, the client finishes immediately.',
    670
  )

  const blockHeading: AnalyzedBlock = {
    id: `p${pageNumber}-b1`,
    pageNumber,
    order: 1,
    kind: 'heading',
    columnIndex: 0,
    fontSize: 14,
    isBold: true,
    bounds: sHeading.bounds,
    displayBounds: sHeading.bounds,
    sentences: [sHeading]
  }
  const blockPara: AnalyzedBlock = {
    id: `p${pageNumber}-b2`,
    pageNumber,
    order: 2,
    kind: 'paragraph',
    columnIndex: 0,
    fontSize: 11,
    isBold: false,
    bounds: { x: 48, y: 670, width: 420, height: 34 },
    displayBounds: { x: 48, y: 670, width: 420, height: 34 },
    sentences: [s1, s2]
  }

  return {
    pageNumber,
    naturalWidth: 595,
    naturalHeight: 842,
    columnCount: 1,
    bodyFontSize: 11,
    hasText: true,
    blocks: [blockHeading, blockPara],
    sentences: [sHeading, s1, s2],
    filteredItems: []
  }
}

describe('F03: SQLite v9 混合 RAG、引用可核验解析与三态聚焦导航（合成素材）', () => {
  let workDir: string
  let dbPath: string

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'foliopair-rag-test-'))
    dbPath = join(workDir, 'test.sqlite')
  })

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  test('数据库从 v8 升级至 v9，支持跨文档同 chunkId 写入、完整性校验与级联清理', () => {
    const legacy = new Database(dbPath)
    const oldDocId = randomUUID()
    legacy.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL UNIQUE, original_filename TEXT NOT NULL,
        display_title TEXT NOT NULL, stored_filename TEXT NOT NULL UNIQUE, byte_size INTEGER NOT NULL,
        page_count INTEGER, imported_at TEXT NOT NULL, starred INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]', folder_id TEXT DEFAULT NULL,
        reading_status TEXT NOT NULL DEFAULT 'unread', is_temporary INTEGER NOT NULL DEFAULT 0,
        source_url TEXT DEFAULT NULL
      );
      CREATE TABLE folders (
        id TEXT PRIMARY KEY NOT NULL, parent_id TEXT, name TEXT NOT NULL,
        faculty_id TEXT NOT NULL DEFAULT '', context_summary TEXT NOT NULL DEFAULT '',
        glossary_json TEXT NOT NULL DEFAULT '[]', inherit_global_glossary INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE reader_state (
        document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL, scale REAL NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE translation_cache (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL, block_id TEXT NOT NULL, source_hash TEXT NOT NULL,
        target_language TEXT NOT NULL, provider_signature TEXT NOT NULL, translated_text TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (document_id, page_number, block_id, target_language)
      );
      CREATE TABLE annotations (
        id TEXT PRIMARY KEY NOT NULL, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL, color TEXT NOT NULL, quote_text TEXT NOT NULL, note TEXT NOT NULL,
        rects_json TEXT NOT NULL, sentence_ids_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE app_settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY NOT NULL, session_key TEXT NOT NULL, role TEXT NOT NULL,
        content TEXT NOT NULL, quote_text TEXT NOT NULL DEFAULT '', context_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      INSERT INTO documents (id, sha256, original_filename, display_title, stored_filename, byte_size, page_count, imported_at)
      VALUES ('${oldDocId}', '${'b'.repeat(64)}', 'old.pdf', 'Migrated V8 Doc', '${oldDocId}.pdf', 512, 2, '2026-11-28T00:00:00.000Z');
      PRAGMA user_version = 8;
    `)
    legacy.close()

    const db = new LibraryDatabase(dbPath)
    try {
      const inspect = new Database(dbPath, { readonly: true })
      try {
        expect(inspect.pragma('user_version', { simple: true })).toBe(DATABASE_VERSION)
      } finally {
        inspect.close()
      }

      const secondDocId = insertSyntheticDoc(db, 'Second Synthetic Doc', 'second')
      const layoutP1 = makeSyntheticLayout(1)
      const chunksP1 = extractRagChunksFromPageLayout(1, layoutP1)
      expect(chunksP1.length).toBeGreaterThan(0)

      // 相同 chunkId 写入两篇不同文献不能冲突
      const status1 = db.upsertDocumentRagChunks({ documentId: oldDocId, pages: [{ pageNumber: 1, chunks: chunksP1 }] })
      const status2 = db.upsertDocumentRagChunks({ documentId: secondDocId, pages: [{ pageNumber: 1, chunks: chunksP1 }] })
      expect(status1.indexedPages).toEqual([1])
      expect(status2.indexedPages).toEqual([1])

      const ftsHits = db.searchDocumentRagFts(oldDocId, buildSafeFtsQuery('RDMA contention')!)
      expect(ftsHits.length).toBeGreaterThan(0)

      // 写入向量后删除文献应同步清理 FTS 与向量并保持库完整性
      db.upsertDocumentRagEmbeddings(oldDocId, 'text-embedding-3-small', [
        { chunkId: chunksP1[1].chunkId, sourceHash: chunksP1[1].sourceHash, vector: [0.6, 0.8] }
      ])
      expect(db.listDocumentRagEmbeddings(oldDocId, 'text-embedding-3-small').size).toBe(1)

      db.deleteDocument(oldDocId)
      expect(db.searchDocumentRagFts(oldDocId, '"RDMA"')).toEqual([])
      expect(() => db.verifyIntegrity()).not.toThrow()
      expect(db.listDocumentRagChunks(secondDocId)).toHaveLength(chunksP1.length)
    } finally {
      db.close()
    }
  })

  test('RagService 支持英文 BM25、中文译文跨语言桥接、划选锚点、总结结构抽样与可选 Embeddings 缓存/回退', async () => {
    const db = new LibraryDatabase(dbPath)
    const docId = insertSyntheticDoc(db, 'DecLock Synthetic Study', 'rag-hybrid')

    let embeddingCalls = 0
    let embeddingShouldFail = false
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/embeddings')) {
        embeddingCalls += 1
        if (embeddingShouldFail) {
          return new Response('Not Found', { status: 404 })
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { input: string[] }
        const data = parsed.input.map((txt, index) => {
          const isTarget = /piggyback|延迟|read/i.test(txt)
          return {
            index,
            embedding: isTarget ? [1, 0, 0] : [0, 1, 0]
          }
        })
        return new Response(
          JSON.stringify({ data, usage: { prompt_tokens: 10, total_tokens: 10 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      return new Response('Unhandled', { status: 500 })
    }

    const rag = new RagService({ database: db, fetchImpl: mockFetch })
    try {
      const p1 = makeSyntheticLayout(1)
      const p2 = makeSyntheticLayout(2)
      const c1 = extractRagChunksFromPageLayout(1, p1)
      const c2 = extractRagChunksFromPageLayout(2, p2)
      // 模拟第 4 页参考文献区域，在全篇总结时应自动跳过
      db.upsertDocumentRagChunks({
        documentId: docId,
        pages: [
          { pageNumber: 1, chunks: c1 },
          { pageNumber: 2, chunks: c2 },
          {
            pageNumber: 4,
            chunks: [
              {
                chunkId: 'p4:ref:0',
                pageNumber: 4,
                chunkOrder: 0,
                blockKey: 'p4-ref',
                sectionKind: 'paragraph',
                sectionHeading: 'References',
                text: '[1] Unrelated Bibliography Reference Item, 1999.',
                sentenceIds: ['p4-s001'],
                rects: [{ x: 48, y: 680, width: 300, height: 12 }],
                sourceHash: '1234567890abcdef'
              }
            ]
          }
        ]
      })

      // 缓存第 2 页中文译文：测试中文提问跨越语种命中第 2 页英文段落
      const p2BlockChunk = c2[1]
      db.upsertPageTranslations(docId, 2, 'zh-CN', 'synthetic-sig', [
        {
          blockId: p2BlockChunk.blockKey,
          sourceHash: p2BlockChunk.sourceHash,
          translatedText: '为隐藏网络延迟，DecLock 在此次 FAA 操作上捎带了一个 READ，以获取完整的锁队列。'
        }
      ])

      expect(tokenizeForRag('网络延迟 piggyback')).toEqual(expect.arrayContaining(['网络', '络延', '延迟', 'piggyback']))
      expect(scoreQuoteMatch('DecLock piggybacks a READ on FAA', c2[1].text)).toBeGreaterThanOrEqual(0.9)
      expect(scoreQuoteMatch('无关内容完全不匹配测试', c2[1].text)).toBe(0)

      // 1. 中文跨语言检索应把第 2 页网络延迟段落排在靠前并绑定 sentenceIds
      const zhEvidences = await rag.retrieveEvidence({
        contexts: [{ documentId: docId, title: 'DecLock Synthetic Study', pageNumber: 1 }],
        query: '如何隐藏网络延迟？',
        mode: 'chat',
        targetLanguage: 'zh-CN'
      })
      expect(zhEvidences[0]?.pageNumber).toBe(2)
      expect(zhEvidences[0]?.quoteText).toContain('piggybacks a READ on FAA')
      expect(zhEvidences[0]?.sentenceIds).toEqual(p2BlockChunk.sentenceIds)

      // 2. 整篇总结应覆盖第 1 页和第 2 页且跳过纯参考文献页
      const overview = await rag.retrieveEvidence({
        contexts: [{ documentId: docId, title: 'DecLock Synthetic Study', pageNumber: 1 }],
        query: '请总结整篇论文的核心方法与结论',
        mode: 'chat',
        targetLanguage: 'zh-CN'
      })
      expect(overview.some(item => item.pageNumber === 1)).toBe(true)
      expect(overview.some(item => item.pageNumber === 2)).toBe(true)
      expect(overview.some(item => item.sectionHeading === 'References')).toBe(false)

      // 3. 开启可选 Embeddings 时命中 /embeddings 并持久化缓存，第二次仅嵌入 query
      const embConfig = {
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-emb',
        model: 'text-embedding-3-small',
        signal: new AbortController().signal
      }
      await rag.retrieveEvidence({
        contexts: [{ documentId: docId, title: 'DecLock Synthetic Study', pageNumber: 1 }],
        query: 'queue piggyback',
        mode: 'chat',
        targetLanguage: 'zh-CN',
        embeddingConfig: embConfig
      })
      expect(embeddingCalls).toBe(2) // query + uncached chunks batch
      expect(db.listDocumentRagEmbeddings(docId, 'text-embedding-3-small').size).toBeGreaterThanOrEqual(4)

      embeddingCalls = 0
      await rag.retrieveEvidence({
        contexts: [{ documentId: docId, title: 'DecLock Synthetic Study', pageNumber: 1 }],
        query: 'queue piggyback again',
        mode: 'chat',
        targetLanguage: 'zh-CN',
        embeddingConfig: embConfig
      })
      expect(embeddingCalls).toBe(1) // chunks 全部复用缓存，仅 query 请求一次

      // 4. /embeddings 返回 404 时静默退化为本地 BM25 不抛错
      embeddingShouldFail = true
      const fallbackRes = await rag.retrieveEvidence({
        contexts: [{ documentId: docId, title: 'DecLock Synthetic Study', pageNumber: 1 }],
        query: 'piggybacks READ latency',
        mode: 'chat',
        targetLanguage: 'zh-CN',
        embeddingConfig: embConfig
      })
      expect(fallbackRes.length).toBeGreaterThan(0)
      expect(selectPagesToIndex(100, new Set([1]), [50], 12)).toContain(50)
    } finally {
      db.close()
    }
  })

  test('TranslationService.chat / runAcademicSkill / explainSelection 注入目标语言与 [R#] 规则并支持无译文缓存直引持久化', async () => {
    let lastSystemPrompt = ''
    let lastUserPrompt = ''
    let serverMode: 'chat-and-skill' | 'explain' = 'chat-and-skill'
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>
      }
      lastSystemPrompt = body.messages[0]?.content ?? ''
      lastUserPrompt = body.messages[body.messages.length - 1]?.content ?? ''
      const refMatches = Array.from(lastUserPrompt.matchAll(/\[(R\d+)\]\s+\([^)]*·\s*P\.(\d+)[^)]*\)\n([^\n]+)/g))
      const p1Ref = refMatches.find(m => m[2] === '1' && /Centralized lock managers/i.test(m[3]))?.[1] ?? 'R1'
      const p2MainRef = refMatches.find(m => m[2] === '2' && /piggybacks a READ/i.test(m[3]))?.[1] ?? 'R2'
      res.setHeader('Content-Type', 'application/json')
      if (serverMode === 'explain') {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: `该句说明“DecLock piggybacks a READ on FAA to obtain the full queue”[${p2MainRef}]，用于降低往返开销。`
                }
              }
            ]
          })
        )
        return
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: `文章首先指出“Centralized lock managers suffer under contention across RDMA fabrics.” [${p1Ref}]，随后说明可以通过附带读取获取完整队列“为隐藏网络延迟，DecLock 在此次 FAA 操作上捎带了一个 READ”[${p2MainRef}]。`
              }
            }
          ]
        })
      )
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port

    let db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage })
    const docId = insertSyntheticDoc(db, 'DecLock Grounded Paper', 'chat-e2e')

    try {
      const ragCheck = new RagService({ database: db })
      const promptSpec = ragCheck.buildGroundedPromptInstructions(true, '简体中文')
      expect(promptSpec).toContain('简体中文')
      expect(promptSpec).toContain('proper nouns')
      expect(promptSpec).toContain('第一个等待者')
      expect(promptSpec).toContain('↖')

      service.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'mock-rag-model', apiKey: 'sk-rag-1234' },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })

      const c1 = extractRagChunksFromPageLayout(1, makeSyntheticLayout(1))
      const c2 = extractRagChunksFromPageLayout(2, makeSyntheticLayout(2))
      db.upsertDocumentRagChunks({
        documentId: docId,
        pages: [
          { pageNumber: 1, chunks: c1 },
          { pageNumber: 2, chunks: c2 }
        ]
      })
      db.upsertPageTranslations(docId, 2, 'zh-CN', 'sig', [
        {
          blockId: c2[1].blockKey,
          sourceHash: c2[1].sourceHash,
          translatedText: '为隐藏网络延迟，DecLock 在此次 FAA 操作上捎带了一个 READ，以获取完整的锁队列。'
        }
      ])

      const sessionKey = `doc:${docId}`
      const chatRes = await service.chat({
        sessionKey,
        question: '总结全文并解释如何隐藏延迟',
        scope: 'active',
        contexts: [{ documentId: docId, title: 'DecLock Grounded Paper', pageNumber: 1 }]
      })
      expect(lastSystemPrompt).toContain('简体中文')
      expect(lastSystemPrompt).toContain('proper nouns')
      expect(lastUserPrompt).toContain('[R1]')
      expect(chatRes.assistantMessage.citations?.length).toBeGreaterThanOrEqual(2)
      const r2 = chatRes.assistantMessage.citations?.find(c => c.pageNumber === 2)
      expect(r2).toBeDefined()
      expect(r2?.matchedQuotes).toContain('为隐藏网络延迟，DecLock 在此次 FAA 操作上捎带了一个 READ')

      // 重开数据库确认 citations_json 持久化且可点击渲染，同时验证紧邻引号后的 [R2] 被吸收不重复出 ↖
      db.close()
      db = new LibraryDatabase(dbPath)
      const reloaded = db.listChatMessages(sessionKey)
      const assistantReloaded = reloaded.find(m => m.role === 'assistant')
      expect(assistantReloaded?.citations?.length).toBeGreaterThanOrEqual(2)

      const parsedSegs = parseInlineCitationsAndQuotes(
        assistantReloaded!.content,
        assistantReloaded!.citations
      )
      const quoteSegs = parsedSegs.filter(s => s.kind === 'quote')
      const citeSegs = parsedSegs.filter(s => s.kind === 'citation')
      expect(quoteSegs.length).toBe(2)
      expect(citeSegs.length).toBe(0)

      // 即使 translation_cache 为空，显式 “译文直引”[R#] 也应直接绑定英文原文并写入 matchedQuotes
      const uncachedDocId = insertSyntheticDoc(db, 'No Translation Cache Paper', 'chat-nocache')
      db.upsertDocumentRagChunks({
        documentId: uncachedDocId,
        pages: [{ pageNumber: 1, chunks: extractRagChunksFromPageLayout(1, makeSyntheticLayout(1)) }]
      })
      const ragNoCache = new RagService({ database: db })
      const ev1: AiMessageCitation = {
        refId: 'R1',
        index: 1,
        documentId: uncachedDocId,
        documentTitle: 'No Translation Cache Paper',
        pageNumber: 1,
        blockKey: c1[1].blockKey,
        quoteText: 'B becomes the first waiter in the wait queue and triggers prefetching.',
        sentenceIds: c1[1].sentenceIds,
        rects: c1[1].rects
      }
      const ev2: AiMessageCitation = {
        refId: 'R2',
        index: 2,
        documentId: uncachedDocId,
        documentTitle: 'No Translation Cache Paper',
        pageNumber: 1,
        blockKey: c1[0].blockKey,
        quoteText: 'Both local graphs share this node structure across levels.',
        sentenceIds: c1[0].sentenceIds,
        rects: c1[0].rects
      }
      const resolvedNoCache = ragNoCache.resolveFinalCitations({
        answerText:
          'B 的情形：B 入队时 wq 为空，B 就是**“第一个等待者”**[R1] → 触发预取。另外**共用这一结构**[R2]。',
        candidateEvidences: [ev1, ev2],
        contexts: [{ documentId: uncachedDocId, title: 'No Translation Cache Paper', pageNumber: 1 }],
        targetLanguage: 'zh-CN'
      })
      expect(resolvedNoCache.find(c => c.refId === 'R1')?.matchedQuotes).toContain('第一个等待者')
      expect(resolvedNoCache.some(c => c.refId === 'R2')).toBe(true)

      // 划词解释也返回 grounded citations 且系统提示词约束目标语言
      serverMode = 'explain'
      const service2 = new TranslationService({ database: db, safeStorage: fakeSafeStorage })
      const explainRes = await service2.explainSelection({
        documentId: docId,
        pageNumber: 2,
        selectedText: 'DecLock piggybacks a READ on FAA to obtain the full queue.',
        mode: 'explain'
      })
      expect(lastSystemPrompt).toContain('简体中文')
      expect(explainRes.citations?.length).toBeGreaterThanOrEqual(1)
      expect(explainRes.citations?.[0]?.pageNumber).toBe(2)
    } finally {
      service.cancelAll()
      db.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  test('parseInlineCitationsAndQuotes / normalizeInlineQuoteMarkers 与三态聚焦导航精确满足需求', () => {
    const p2Layout = makeSyntheticLayout(2)
    const p2Chunks = extractRagChunksFromPageLayout(2, p2Layout)
    const chunk = p2Chunks[1]

    const citation: AiMessageCitation = {
      refId: 'R1',
      index: 1,
      documentId: randomUUID(),
      documentTitle: 'Synthetic Lock Paper',
      pageNumber: 2,
      blockKey: chunk.blockKey,
      sectionHeading: chunk.sectionHeading,
      quoteText: chunk.text,
      matchedQuotes: ['为隐藏网络延迟，DecLock 在此次 FAA 操作上捎带了一个 READ'],
      sentenceIds: chunk.sentenceIds,
      rects: chunk.rects
    }
    const citation2: AiMessageCitation = {
      ...citation,
      refId: 'R2',
      index: 2,
      blockKey: p2Chunks[2]?.blockKey ?? chunk.blockKey,
      quoteText: 'The record-local graph and transaction-local graph share the same structure.'
    }

    // 1. “译文直引”[R#] 吸收紧随的 [R#]（含超短中文直引与加粗写法）；无引号 **共用这一结构**[R2] 保持独立 ↖
    const segDirect = parseInlineCitationsAndQuotes(
      'B 入队时 wq 为空，B 就是“第一个等待者”[R1] → 触发预取，短词如“锁头”[R1] 与 P.2 亦参考 [R2]。',
      [citation, citation2]
    )
    const quoteSegs = segDirect.filter(s => s.kind === 'quote')
    const citeSegs = segDirect.filter(s => s.kind === 'citation')
    expect(quoteSegs.map(q => (q.kind === 'quote' ? q.innerText : ''))).toEqual(['第一个等待者', '锁头'])
    expect(citeSegs.map(c => (c.kind === 'citation' ? c.refId : ''))).toEqual(['R2'])
    expect(segDirect.some(s => s.kind === 'page-ref' && s.pageNumber === 2)).toBe(true)

    expect(normalizeInlineQuoteMarkers('B 就是**“第一个等待者”**[R1]')).toBe('B 就是**“第一个等待者”[R1]**')
    expect(normalizeInlineQuoteMarkers('B 就是“**第一个等待者**”[R1]')).toBe('B 就是**“第一个等待者”[R1]**')
    expect(normalizeInlineQuoteMarkers('记录局部图和事务局部图**共用这一结构**[R2]。')).toBe(
      '记录局部图和事务局部图**共用这一结构**[R2]。'
    )

    // 2. 裸引号与无效标记兼容：有效裸引号可识别，无效 [99]/[R99] 与无关短引号 "short" 不生成伪引用，也不吞字
    const segments = parseInlineCitationsAndQuotes(
      '要点见“DecLock piggybacks a READ on FAA to obtain the full queue”，另见“未命中无效”[R99] 与 [99] 与 "short"。',
      [citation]
    )
    expect(segments.some(s => s.kind === 'quote' && s.citation.refId === 'R1')).toBe(true)
    expect(segments.some(s => s.kind === 'citation')).toBe(false)
    expect(segments.some(s => s.kind === 'text' && s.value.includes('[R99]'))).toBe(true)
    expect(segments.some(s => s.kind === 'text' && s.value.includes('[99]'))).toBe(true)

    // 3. 双引号精准缩窄到单句（不连带同块第二句）
    const narrowed = resolveCitationFocusTarget(
      citation,
      p2Layout,
      'DecLock piggybacks a READ on FAA to obtain the full queue'
    )
    expect(narrowed.sentenceIds).toEqual(['p2-s002'])

    // 4. 验证四种视图与锁定态组合：尤其 dual + unlocked 必须设置 suppressRightOverlay: true
    const dualLocked = buildCitationActiveLink({
      target: narrowed,
      viewMode: 'dual',
      scrollSyncLocked: true,
      focusToken: 1
    })
    expect(dualLocked.suppressLeftOverlay).toBe(false)
    expect(dualLocked.suppressRightOverlay).toBe(false)

    const dualUnlocked = buildCitationActiveLink({
      target: narrowed,
      viewMode: 'dual',
      scrollSyncLocked: false,
      focusToken: 2
    })
    expect(dualUnlocked.suppressLeftOverlay).toBe(false)
    expect(dualUnlocked.suppressRightOverlay).toBe(true)

    const sourceOnly = buildCitationActiveLink({
      target: narrowed,
      viewMode: 'source',
      scrollSyncLocked: false,
      focusToken: 3
    })
    expect(sourceOnly.suppressLeftOverlay).toBe(false)
    expect(sourceOnly.suppressRightOverlay).toBe(false)

    const transOnly = buildCitationActiveLink({
      target: narrowed,
      viewMode: 'translation',
      scrollSyncLocked: false,
      focusToken: 4
    })
    expect(transOnly.origin).toBe('right')
    expect(transOnly.suppressRightOverlay).toBe(false)
  })
})
