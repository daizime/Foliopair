import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LibraryDatabase } from '../../src/main/services/database'
import { requestLiteratureResponse } from '../../src/main/services/literature-http'
import {
  OfflineDictionary,
  matchDefinitionsInTranslatedSentence
} from '../../src/main/services/offline-dictionary'
import {
  QUICK_TRANSLATE_CACHE_KEY,
  QUICK_TRANSLATE_SETTINGS_KEY,
  QuickTranslateService
} from '../../src/main/services/quick-translate-service'
import {
  classifyQuickTranslateSelection,
  resolveAlignedPageTranslation
} from '../../src/renderer/src/features/study/quick-translate-rules'
import {
  computeStableTranslationBlockKey,
  hashTranslationBlockSource,
  type PageLayoutResult
} from '../../src/renderer/src/features/reader/layout-analysis'
import type { TranslatedBlockRecord } from '../../src/shared/contracts'

const tempDirs: string[] = []

function createTempDatabase(): LibraryDatabase {
  const dir = mkdtempSync(join(tmpdir(), 'foliopair-qt-'))
  tempDirs.push(dir)
  return new LibraryDatabase(join(dir, 'foliopair.sqlite'))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('内置离线词典与当前页译文反查', () => {
  const dict = new OfflineDictionary()

  test('内置 ECDICT 核心学术词典可离线加载并命中科研词汇与词形还原', () => {
    const stats = dict.getStats()
    expect(stats.entryCount).toBeGreaterThan(50_000)
    expect(stats.inflectionCount).toBeGreaterThan(30_000)

    const contention = dict.lookup('Contention')
    expect(contention).not.toBeNull()
    expect(contention?.phonetic).toBeTruthy()
    expect(contention?.definitions.some(d => d.meaning.includes('争用'))).toBe(true)

    // 通过预构建词形表还原到原形 amortize
    const amortized = dict.lookup('amortized')
    expect(amortized).not.toBeNull()
    expect(amortized?.lemma).toBe('amortize')
    expect(amortized?.conciseText).toMatch(/摊销|偿还/)

    // 学术拉丁短语与连字符复合词
    expect(dict.lookup('in situ')).not.toBeNull()
    expect(dict.lookup('trade off')?.matchedKey).toBe('trade-off')
    expect(dict.lookup('dis-aggregated')).not.toBeNull()

    // 原型链敏感词安全隔离：绝不误命中 Object.prototype 方法而崩溃
    expect(() => dict.lookup('toString')).not.toThrow()
    expect(dict.lookup('toString')).toBeNull()
    expect(dict.lookup('valueOf')).toBeNull()
    expect(dict.lookup('hasOwnProperty')).toBeNull()
    expect(dict.lookup('isPrototypeOf')).toBeNull()
    expect(dict.lookup('__proto__')?.matchedKey).toBe('proto')
    expect(dict.lookup('constructor')?.matchedKey).toBe('constructor')
  })

  test('结合当前页中文译文句反查词典候选义项，高精度高亮「本句译作」且不单字误报', () => {
    const contention = dict.lookup('contention')!
    const matched = matchDefinitionsInTranslatedSentence(
      contention.definitions,
      '在争用下吞吐量会下降，而现代阅读器会保留精确坐标。'
    )
    expect(matched?.term).toBe('争用')

    const stochastic = dict.lookup('stochastic')!
    const stemMatched = matchDefinitionsInTranslatedSentence(
      stochastic.definitions,
      '本文采用随机梯度下降方法优化参数。'
    )
    expect(stemMatched?.term).toBe('随机')

    // 当译文句中并未出现词典对应义项时返回 undefined，不胡乱猜测
    const miss = matchDefinitionsInTranslatedSentence(
      contention.definitions,
      '该系统在多节点环境中运行稳定。'
    )
    expect(miss).toBeUndefined()
  })
})

describe('划选体量自适应分流与本页已译整句复用', () => {
  test('按词数、句数与字符数区分单词、1–2 句短句和大段选区，自动静默公式/纯数字/同语种', () => {
    expect(classifyQuickTranslateSelection('contention')).toEqual({
      kind: 'word',
      text: 'contention',
      wordCount: 1
    })
    expect(classifyQuickTranslateSelection('in situ')).toEqual({
      kind: 'word',
      text: 'in situ',
      wordCount: 2
    })
    expect(
      classifyQuickTranslateSelection(
        'The throughput degrades under contention. Modern readers preserve exact PDF coordinates.'
      )
    ).toMatchObject({
      kind: 'short-sentence',
      sentenceCount: 2
    })

    // 超过 2 句或 > 45 词 / > 180 字符的大段文本仅触发迷你「译」浮标
    const longParagraph =
      'First sentence introduces the system architecture and memory disaggregation design cleanly. ' +
      'Second sentence explains the caching hierarchy and lock contention mitigation strategy in detail. ' +
      'Third sentence summarizes empirical throughput improvements across all evaluated workloads.'
    expect(classifyQuickTranslateSelection(longParagraph)).toMatchObject({
      kind: 'long-selection'
    })

    // 公式、引用编号、URL、已是目标语言的中文文本自动静默
    expect(classifyQuickTranslateSelection('x_i = ∑_{j=1}^n α_j + β')).toEqual({
      kind: 'ignore',
      reason: 'formula'
    })
    expect(classifyQuickTranslateSelection('throughput', { isFormulaBlockOnly: true })).toEqual({
      kind: 'ignore',
      reason: 'formula'
    })
    expect(classifyQuickTranslateSelection('[12, 14]')).toEqual({
      kind: 'ignore',
      reason: 'non-translatable'
    })
    expect(classifyQuickTranslateSelection('https://arxiv.org/abs/2401.00001')).toEqual({
      kind: 'ignore',
      reason: 'non-translatable'
    })
    expect(classifyQuickTranslateSelection('在争用下吞吐量会下降。', { targetLanguage: 'zh-CN' })).toEqual({
      kind: 'ignore',
      reason: 'same-language'
    })
  })

  test('本页已译时：划整句直接复用本页译文，划单个词/短语仅返回对齐句供语境反查', () => {
    const s1Rect = { x: 40, y: 620, width: 220, height: 14 }
    const s1Display = { x: 40, y: 120, width: 220, height: 14 }
    const s2Rect = { x: 40, y: 604, width: 220, height: 14 }
    const s2Display = { x: 40, y: 138, width: 220, height: 14 }
    const block: PageLayoutResult['blocks'][number] = {
      id: 'b-1',
      pageNumber: 1,
      kind: 'paragraph',
      columnIndex: 0,
      order: 0,
      bounds: { x: 40, y: 600, width: 220, height: 48 },
      displayBounds: { x: 40, y: 120, width: 220, height: 48 },
      fontSize: 10,
      isBold: false,
      sentences: [
        {
          id: 'p1-s1',
          pageNumber: 1,
          blockId: 'b-1',
          blockKind: 'paragraph',
          columnIndex: 0,
          order: 0,
          text: 'The throughput degrades under contention.',
          rects: [s1Rect],
          displayRects: [s1Display],
          bounds: s1Rect,
          displayBounds: s1Display,
          fragments: [],
          crossColumn: false
        },
        {
          id: 'p1-s2',
          pageNumber: 1,
          blockId: 'b-1',
          blockKind: 'paragraph',
          columnIndex: 0,
          order: 1,
          text: 'Modern readers preserve exact coordinates.',
          rects: [s2Rect],
          displayRects: [s2Display],
          bounds: s2Rect,
          displayBounds: s2Display,
          fragments: [],
          crossColumn: false
        }
      ]
    }
    const layout: PageLayoutResult = {
      pageNumber: 1,
      naturalWidth: 612,
      naturalHeight: 792,
      hasText: true,
      columnCount: 1,
      bodyFontSize: 10,
      blocks: [block],
      sentences: block.sentences,
      filteredItems: []
    }
    const blockKey = computeStableTranslationBlockKey(block)
    const sourceText = 'The throughput degrades under contention. Modern readers preserve exact coordinates.'
    const translatedRecord: TranslatedBlockRecord = {
      blockId: blockKey,
      sourceHash: hashTranslationBlockSource(sourceText),
      translatedText: '在争用下吞吐量会下降。现代阅读器保留精确坐标。',
      providerSignature: 'synthetic',
      updatedAt: new Date().toISOString()
    }
    const pageTranslations = new Map([[blockKey, translatedRecord]])

    // 划选整句（覆盖率 100%）-> 直接复用本页译文
    const sentenceAligned = resolveAlignedPageTranslation({
      selectedText: 'The throughput degrades under contention.',
      sentenceIds: ['p1-s1'],
      blockKeys: [blockKey],
      layout,
      pageTranslations,
      mode: 'short-sentence'
    })
    expect(sentenceAligned.reusablePageTranslation).toBe('在争用下吞吐量会下降。')
    expect(sentenceAligned.coverageRatio).toBeGreaterThan(0.95)

    // 仅划选句中单词 -> 不当整句返回，但提供 alignedTranslatedSentence 用于词典反查「本句译作：争用」
    const wordAligned = resolveAlignedPageTranslation({
      selectedText: 'contention',
      sentenceIds: ['p1-s1'],
      blockKeys: [blockKey],
      layout,
      pageTranslations,
      mode: 'word'
    })
    expect(wordAligned.reusablePageTranslation).toBeUndefined()
    expect(wordAligned.alignedTranslatedSentence).toBe('在争用下吞吐量会下降。')

    // 仅划选句内短子句（覆盖率 < 70%）-> 不误用整句译文
    const clauseAligned = resolveAlignedPageTranslation({
      selectedText: 'under contention',
      sentenceIds: ['p1-s1'],
      blockKeys: [blockKey],
      layout,
      pageTranslations,
      mode: 'short-sentence'
    })
    expect(clauseAligned.reusablePageTranslation).toBeUndefined()
  })
})

describe('QuickTranslateService 主进程四层链路、外部通道回退与本地缓存', () => {
  const sentence = { mode: 'sentence', text: 'A synthetic sentence from an unpublished draft.' } as const
  const online = { enabled: true, onlineEnabled: true, preferredSource: 'mymemory' } as const
  const syntheticResponse = (): Response =>
    Response.json({ responseStatus: 200, responseData: { translatedText: '合成测试译文。' } })

  test('划词默认开启但仅限本地，词库优先于离线词典，关闭后拒绝查询', async () => {
    const db = createTempDatabase()
    try {
      let externalCalls = 0
      const service = new QuickTranslateService({
        database: db,
        httpRequest: async () => {
          externalCalls += 1
          return new Response('[]', { status: 200 })
        }
      })

      const defaults = service.getSettings()
      expect(defaults.enabled).toBe(true)
      expect(defaults.onlineEnabled).toBe(false)
      expect(defaults.preferredSource).toBe('auto')
      expect((defaults.dictionaryEntryCount ?? 0)).toBeGreaterThan(50_000)
      expect((await service.lookup(sentence)).offlineOnlyBlocked).toBe(true)
      expect(externalCalls).toBe(0)

      // 词库命中优先于离线词典（0 外部请求）
      db.setSetting(
        'translation.settings.v1',
        JSON.stringify({
          targetLanguage: 'zh-CN',
          glossary: [{ source: 'contention', target: '资源竞争' }]
        })
      )
      const glossaryHit = await service.lookup({
        text: 'contention',
        mode: 'word',
        translatedSentence: '高并发场景下资源竞争显著加剧。'
      })
      expect(glossaryHit.source).toBe('glossary')
      expect(glossaryHit.translatedText).toBe('资源竞争')
      expect(glossaryHit.contextMatch?.term).toBe('资源竞争')
      expect(externalCalls).toBe(0)

      // 未入词库的单词走内置离线词典并命中「本句译作」
      const dictHit = await service.lookup({
        text: 'stochastic',
        mode: 'word',
        translatedSentence: '该算法基于随机采样构建估计。'
      })
      expect(dictHit.source).toBe('offline-dict')
      expect(dictHit.contextMatch?.term).toBe('随机')
      expect(externalCalls).toBe(0)

      // 关闭外部免费翻译后，未译短句返回 offlineOnlyBlocked 且零网络调用
      const saved = service.saveSettings({
        enabled: true,
        onlineEnabled: false,
        preferredSource: 'auto'
      })
      expect(saved.onlineEnabled).toBe(false)
      const blocked = await service.lookup({
        text: 'This untranslated synthetic sentence needs external translation.',
        mode: 'sentence'
      })
      expect(blocked.offlineOnlyBlocked).toBe(true)
      expect(externalCalls).toBe(0)

      // 关闭总开关可正常持久保存，且主进程权威拒绝后续 lookup 调用
      expect(
        service.saveSettings({ enabled: false, onlineEnabled: true, preferredSource: 'bing' }).enabled
      ).toBe(false)
      expect(service.getSettings().enabled).toBe(false)
      await expect(service.lookup({ text: 'contention', mode: 'word' })).rejects.toThrow('已关闭')
      expect(externalCalls).toBe(0)
    } finally {
      db.close()
    }
  })

  test('旧版默认联网设置不沿用，只有主动开启后才持久化联网选择', async () => {
    const db = createTempDatabase()
    try {
      const httpRequest = vi.fn(async () => syntheticResponse())
      const create = (): QuickTranslateService => new QuickTranslateService({ database: db, httpRequest })
      db.setSetting(QUICK_TRANSLATE_SETTINGS_KEY, JSON.stringify(online))
      const legacy = create()
      expect(legacy.getSettings()).toMatchObject({ ...online, onlineEnabled: false })
      expect((await legacy.lookup(sentence)).offlineOnlyBlocked).toBe(true)
      expect(httpRequest).not.toHaveBeenCalled()

      legacy.saveSettings(online)
      const reopened = create()
      expect(reopened.getSettings()).toMatchObject(online)
      expect(reopened.getSettings()).not.toHaveProperty('onlineOptIn')
      expect((await reopened.lookup(sentence)).source).toBe('mymemory')
      reopened.saveSettings({ ...online, onlineEnabled: false })
      expect(create().getSettings().onlineEnabled).toBe(false)
      expect(httpRequest).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  test('清空文献库后不再命中内存或 SQLite 中的原文与译文', async () => {
    const db = createTempDatabase()
    try {
      const httpRequest = vi.fn(async () => syntheticResponse())
      const service = new QuickTranslateService({ database: db, httpRequest })
      service.saveSettings(online)
      expect((await service.lookup(sentence)).source).toBe('mymemory')
      expect((await service.lookup(sentence)).source).toBe('local-cache')
      expect(db.getSetting(QUICK_TRANSLATE_CACHE_KEY)).toContain('合成测试译文')
      service.clearCache()
      db.resetLibrary()
      expect(db.getSetting(QUICK_TRANSLATE_CACHE_KEY)).toBeNull()
      service.saveSettings({ ...online, onlineEnabled: false })
      expect((await service.lookup(sentence)).offlineOnlyBlocked).toBe(true)
      const reopened = new QuickTranslateService({ database: db, httpRequest })
      expect((await reopened.lookup(sentence)).offlineOnlyBlocked).toBe(true)
      expect(httpRequest).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
    }
  })

  test.each(['cancel', 'clearCache', 'offline', 'disabled'])('%s 后丢弃不响应取消的合成请求，不回退、不写缓存', async action => {
    const db = createTempDatabase()
    try {
      let respond!: (response: Response) => void
      const httpRequest = vi.fn(() => new Promise<Response>(resolve => { respond = resolve }))
      const service = new QuickTranslateService({ database: db, httpRequest })
      service.saveSettings(online)
      const pending = service.lookup({ ...sentence, requestId: 'synthetic-test' })
      if (action === 'cancel') service.cancel('synthetic-test')
      else if (action === 'clearCache') service.clearCache()
      else if (action === 'offline') service.saveSettings({ ...online, onlineEnabled: false })
      else service.saveSettings({ ...online, enabled: false })
      await expect(pending).rejects.toThrow('已取消')
      const late = syntheticResponse()
      respond(late)
      await Promise.resolve()
      expect(late.bodyUsed).toBe(true)
      expect(httpRequest).toHaveBeenCalledTimes(1)
      expect(db.getSetting(QUICK_TRANSLATE_CACHE_KEY)).toBeNull()
    } finally {
      db.close()
    }
  })

  test('只收到响应头时也在 6 秒内取消停滞的正文，随后切换到备用通道', async () => {
    const db = createTempDatabase()
    vi.useFakeTimers()
    try {
      const cancelBody = vi.fn()
      const signals: AbortSignal[] = []
      const service = new QuickTranslateService({
        database: db,
        httpRequest: async (_url, _headers, signal) => {
          signals.push(signal)
          if (signals.length === 1) return new Response(new ReadableStream({ cancel: cancelBody }))
          return syntheticResponse()
        }
      })
      service.saveSettings({ ...online, preferredSource: 'auto' })
      const pending = service.lookup(sentence)
      await vi.advanceTimersByTimeAsync(5999)
      expect(cancelBody).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(signals[0].aborted).toBe(true)
      expect(cancelBody).toHaveBeenCalledTimes(1)
      expect((await pending).source).toBe('mymemory')
      expect(signals).toHaveLength(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
      db.close()
    }
  })

  test('通过本地合成 127.0.0.1 服务实测 Bing POST 会话、回退 MyMemory/Google 与本地 LRU 缓存', async () => {
    const db = createTempDatabase()
    const hits: string[] = []
    let failBing = false
    let failMyMemory = false

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      hits.push(`${req.method} ${url.pathname}`)
      const chunks: Buffer[] = []
      req.on('data', chunk => chunks.push(Buffer.from(chunk)))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (url.pathname === '/qt/bing/translator') {
          if (failBing) {
            res.writeHead(503)
            res.end('unavailable')
            return
          }
          res.writeHead(302, {
            Location: '/qt/bing-alt/translator',
            'Set-Cookie': 'EDGE_REDIR=1; Path=/'
          })
          res.end()
          return
        }
        if (url.pathname === '/qt/bing-alt/translator') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Set-Cookie': 'MUID=testcookie; Path=/'
          })
          res.end(
            '<html><script>IG:"SYNTHETIC_IG";var params_AbusePreventionHelper = [1700000000,"SYN_TOKEN",3600000];</script><div data-iid="translator.5028"></div></html>'
          )
          return
        }
        if (url.pathname === '/qt/bing-alt/ttranslatev3') {
          if (failBing || !body.includes('token=SYN_TOKEN') || !String(req.headers.cookie ?? '').includes('EDGE_REDIR=1')) {
            res.writeHead(401)
            res.end('unauthorized')
            return
          }
          const params = new URLSearchParams(body)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(
            JSON.stringify([
              {
                detectedLanguage: { language: 'en' },
                translations: [{ text: `必应合成译文：${params.get('text')}`, to: 'zh-Hans' }]
              }
            ])
          )
          return
        }
        if (url.pathname === '/qt/mymemory/get') {
          if (failMyMemory) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ responseStatus: 403, responseData: { translatedText: 'MYMEMORY WARNING: QUOTA' } }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(
            JSON.stringify({
              responseStatus: 200,
              responseData: { translatedText: `MyMemory 合成译文：${url.searchParams.get('q')}` }
            })
          )
          return
        }
        if (url.pathname === '/qt/google/translate_a/single') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify([[[`Google 合成译文：${url.searchParams.get('q')}`, url.searchParams.get('q')]], null, 'en']))
          return
        }
        res.writeHead(404)
        res.end('not found')
      })
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`

    try {
      const service = new QuickTranslateService({
        database: db,
        httpRequest: requestLiteratureResponse,
        bingBaseUrl: `${base}/qt/bing`,
        myMemoryBaseUrl: `${base}/qt/mymemory`,
        googleBaseUrl: `${base}/qt/google`,
        allowInsecureTestBase: base
      })
      service.saveSettings({ enabled: true, onlineEnabled: true, preferredSource: 'auto' })

      // 1. 首次短句走 Bing 302 跳转 + Cookie 透传 + POST 成功
      const r1 = await service.lookup({
        text: 'Synthetic benchmark proves low latency.',
        mode: 'sentence'
      })
      expect(r1.source).toBe('bing')
      expect(r1.translatedText).toBe('必应合成译文：Synthetic benchmark proves low latency.')
      expect(hits).toEqual([
        'GET /qt/bing/translator',
        'GET /qt/bing-alt/translator',
        'POST /qt/bing-alt/ttranslatev3'
      ])

      // 2. 再次查同句命中 SQLite 本地缓存，不再发任何 HTTP 请求
      const hitsBeforeCache = hits.length
      const r1Cached = await service.lookup({
        text: 'Synthetic benchmark proves low latency.',
        mode: 'sentence'
      })
      expect(r1Cached.source).toBe('local-cache')
      expect(r1Cached.cachedFrom).toBe('bing')
      expect(r1Cached.translatedText).toBe(r1.translatedText)
      expect(hits.length).toBe(hitsBeforeCache)

      // 3. Bing 故障时自动回退至 MyMemory
      failBing = true
      const r2 = await service.lookup({
        text: 'Fallback path tests reliability.',
        mode: 'sentence'
      })
      expect(r2.source).toBe('mymemory')
      expect(r2.translatedText).toBe('MyMemory 合成译文：Fallback path tests reliability.')

      // 4. Bing 与 MyMemory 同时受限时自动回退至 Google
      failMyMemory = true
      const r3 = await service.lookup({
        text: 'Third fallback ensures resilience.',
        mode: 'sentence'
      })
      expect(r3.source).toBe('google')
      expect(r3.translatedText).toBe('Google 合成译文：Third fallback ensures resilience.')
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
      db.close()
    }
  })
})
