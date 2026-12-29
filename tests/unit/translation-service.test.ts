import { DATABASE_VERSION } from '../../src/main/services/database/migrations'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Database from 'better-sqlite3'
import { LibraryDatabase } from '../../src/main/services/database'
import {
  buildAcademicPrompt,
  buildExplainPrompt,
  detectLocalAiClients,
  extractCliErrorDetail,
  hasAllExpectedFormulaPlaceholders,
  isStaleWindowsAppxCodexPath,
  normalizeTranslatedBlockText,
  parseBatchTranslationOutput,
  resolveCliExecutable,
  TranslationService,
  type SafeStorageAdapter
} from '../../src/main/services/translation-service'
import { saveTranslationSettingsSchema } from '../../src/shared/schemas'
import { writeSyntheticNodeCli } from '../synthetic-node-cli'

let workRoot: string
let dbPath: string

const fakeSafeStorage: SafeStorageAdapter = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: plain => Buffer.from(`MOCKENC:${plain}`, 'utf8'),
  decryptString: buf => {
    const str = buf.toString('utf8')
    if (!str.startsWith('MOCKENC:')) throw new Error('Invalid ciphertext')
    return str.slice('MOCKENC:'.length)
  }
}

async function authorizeCurrentSyntheticCli(service: TranslationService): Promise<void> {
  const settings = service.getSettings()
  await service.authorizeCliSettings({ provider: 'cli', targetLanguage: settings.targetLanguage,
    openai: { baseUrl: settings.openai.baseUrl, model: settings.openai.model },
    cli: { preset: settings.cli.preset, command: settings.cli.command, model: settings.cli.model,
      extraArgs: settings.cli.extraArgs, timeoutSec: settings.cli.timeoutSec } })
}

beforeEach(async () => {
  workRoot = await mkdtemp(join(tmpdir(), 'paperflow-trans-'))
  dbPath = join(workRoot, 'paperflow.sqlite')
})

afterEach(async () => {
  await rm(workRoot, { recursive: true, force: true })
})

function insertSampleDocument(db: LibraryDatabase): string {
  const id = randomUUID()
  db.insertDocument({
    id,
    sha256: 'a'.repeat(64),
    originalFilename: 'sample.pdf',
    displayTitle: 'sample',
    storedFilename: `${id}.pdf`,
    byteSize: 1024,
    pageCount: 2,
    importedAt: new Date().toISOString()
  })
  return id
}

test.each(['删除文献', '重置文献库'])('合成对话：%s 后迟到的响应不能恢复文摘和历史', async action => {
  const db = new LibraryDatabase(dbPath)
  const docId = insertSampleDocument(db)
  const sessionKey = `doc:${docId}`
  let finish!: (response: Response) => void
  const fetchImpl = vi.fn<typeof fetch>().mockReturnValue(new Promise(resolve => { finish = resolve }))
  const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, fetchImpl })
  try {
    db.appendChatMessage({ sessionKey, role: 'user', content: '合成历史文摘' })
    db.appendChatMessage({ sessionKey: 'workspace:general', role: 'user', content: '合成独立对话' })
    const pending = service.chat({ sessionKey, scope: 'free', contexts: [], question: '合成问题' })
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce())
    if (action === '删除文献') {
      service.cancel(docId)
      db.deleteDocument(docId)
      expect(db.listChatMessages('workspace:general')).toHaveLength(1)
    } else {
      service.cancel()
      db.resetLibrary()
    }
    finish(Response.json({ choices: [{ message: { content: '合成迟到响应' } }] }))
    await expect(pending).rejects.toThrow(/取消/)
    expect(db.listChatMessages(sessionKey)).toEqual([])
  } finally {
    service.cancelAll()
    db.close()
  }
})

test('切换语言会终止旧页翻译，新进度只携带当前请求版本（合成响应）', async () => {
  const db = new LibraryDatabase(dbPath)
  const documentId = insertSampleDocument(db)
  let finish!: (response: Response) => void
  const response = new Promise<Response>(resolve => { finish = resolve })
  const reply = (text: string): Response => Response.json({
    choices: [{ message: { content: JSON.stringify({ translations: [{ id: 'test', text }] }) } }]
  })
  const fetchImpl = vi.fn<typeof fetch>().mockReturnValueOnce(response).mockResolvedValueOnce(reply('新しい訳'))
  const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, fetchImpl })
  try {
    const input = { documentId, pageNumber: 1, blocks: [
      { blockId: 'test', kind: 'paragraph' as const, sourceText: 'Synthetic.', sourceHash: '2222222222222222' }
    ] }
    const progress = vi.fn()
    const stale = service.translatePage({ ...input, clientRevision: 0 }, progress)
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce())
    const current = service.getSettings()
    service.saveSettings({
      provider: 'openai-compatible', targetLanguage: 'ja',
      openai: { baseUrl: current.openai.baseUrl, model: current.openai.model },
      cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
    })
    finish(reply('旧译文'))
    await expect(stale).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(progress).not.toHaveBeenCalled()
    await service.translatePage({ ...input, clientRevision: 1 }, progress)
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ clientRevision: 1 }))
    expect(db.getPageTranslations(documentId, 1, 'zh-CN')).toHaveLength(0)
    expect(db.getPageTranslations(documentId, 1, 'ja')[0]?.translatedText).toBe('新しい訳')
  } finally {
    service.cancelAll()
    db.close()
  }
})

test('合成论文在检索期间取消对话后不会继续发出模型请求', async () => {
  const db = new LibraryDatabase(dbPath)
  const docId = insertSampleDocument(db)
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 500 }))
  const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, fetchImpl })
  try {
    const pending = service.chat({
      requestId: 'synthetic-cancel',
      sessionKey: `doc:${docId}`,
      scope: 'all-open',
      question: '合成测试',
      contexts: [{ documentId: docId, title: 'Synthetic paper', excerpt: 'Synthetic passage' }]
    })
    service.cancelAiTask('synthetic-cancel')
    await expect(pending).rejects.toThrow(/取消/)
    expect(fetchImpl).not.toHaveBeenCalled()
  } finally {
    service.cancelAll()
    db.close()
  }
})

test.each(['停止翻译', '清空译文', '取消整篇任务'])('合成论文对话与翻译隔离：%s', async action => {
  const db = new LibraryDatabase(dbPath)
  const docId = insertSampleDocument(db)
  const fetchImpl = vi.fn<typeof fetch>(async () =>
    Response.json({ choices: [{ message: { content: '合成对话成功' } }] })
  )
  const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, fetchImpl })
  try {
    const pending = service.chat({
      requestId: 'synthetic-chat',
      sessionKey: `doc:${docId}`,
      scope: 'all-open',
      question: '合成测试',
      contexts: [{ documentId: docId, title: 'Synthetic paper', excerpt: 'Synthetic passage' }]
    })
    if (action === '取消整篇任务') {
      service.cancel(docId)
      await expect(pending).rejects.toThrow(/取消/)
      expect(fetchImpl).not.toHaveBeenCalled()
    } else {
      if (action === '停止翻译') service.cancelPageTranslations(docId)
      else service.clearDocumentTranslations(docId)
      await expect(pending).resolves.toMatchObject({ assistantMessage: { content: '合成对话成功' } })
    }
  } finally {
    service.cancelAll()
    db.close()
  }
})

test.each(['批量请求', '单块重试'])('合成译文取消后，迟到响应不能覆盖新译文：%s', async stage => {
  const db = new LibraryDatabase(dbPath)
  const docId = insertSampleDocument(db)
  const reply = (text: string): Response => {
    const content = JSON.stringify({ translations: [{ id: 'blk-1', text }] })
    return Response.json({ choices: [{ message: { content } }] })
  }
  // 模拟不响应 abort 的后端，故意在新请求完成后才返回旧结果。
  let finishOld!: (value: Response) => void
  const oldResponse = new Promise<Response>(resolve => { finishOld = resolve })
  const fetchImpl = vi.fn<typeof fetch>()
  if (stage === '单块重试') fetchImpl.mockResolvedValueOnce(reply('遗漏公式'))
  fetchImpl.mockReturnValueOnce(oldResponse).mockResolvedValueOnce(reply('新译文 ⟪M1⟫。'))
  const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, fetchImpl })
  try {
    const input = {
      documentId: docId, pageNumber: 1,
      blocks: [{ blockId: 'blk-1', kind: 'paragraph' as const, sourceText: 'Study ⟪M1⟫.', sourceHash: '2222222222222222' }]
    }
    const progress = vi.fn()
    const stale = service.translatePage(input, progress)
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(stage === '单块重试' ? 2 : 1))
    if (stage === '单块重试') service.clearDocumentTranslations(docId)
    else service.cancelPageTranslations(docId)
    const fresh = await service.translatePage(input)
    expect(fresh.items[0].translatedText).toBe('新译文 ⟪M1⟫。')
    finishOld(reply('旧译文 ⟪M1⟫。'))
    await expect(stale).rejects.toMatchObject({ code: 'CANCELLED', message: '翻译任务已取消。' })
    expect(progress).not.toHaveBeenCalled()
    expect(service.getPageTranslations(docId, 1)[0].translatedText).toBe('新译文 ⟪M1⟫。')
  } finally {
    service.cancelAll()
    db.close()
  }
})

describe('SQLite v1 -> v2 无损迁移与缓存级联', () => {
  test('从 user_version=1 老库无损升级到 2，保留原文献与进度并创建翻译缓存表', () => {
    const raw = new Database(dbPath)
    const docId = randomUUID()
    raw.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY NOT NULL,
        sha256 TEXT NOT NULL UNIQUE,
        original_filename TEXT NOT NULL,
        display_title TEXT NOT NULL,
        stored_filename TEXT NOT NULL UNIQUE,
        byte_size INTEGER NOT NULL,
        page_count INTEGER,
        imported_at TEXT NOT NULL
      );
      CREATE TABLE reader_state (
        document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL,
        scale REAL NOT NULL,
        updated_at TEXT NOT NULL
      );
      PRAGMA user_version = 1;
    `)
    raw.prepare(`
      INSERT INTO documents (id, sha256, original_filename, display_title, stored_filename, byte_size, page_count, imported_at)
      VALUES (?, ?, 'legacy.pdf', 'Legacy Paper', ?, 512, 3, ?)
    `).run(docId, 'b'.repeat(64), `${docId}.pdf`, '2026-10-28T00:00:00.000Z')
    raw.prepare(`
      INSERT INTO reader_state (document_id, page_number, scale, updated_at)
      VALUES (?, 2, 1.25, ?)
    `).run(docId, '2026-10-28T00:00:00.000Z')
    raw.close()

    const db = new LibraryDatabase(dbPath)
    try {
      expect(db.listDocuments().map(d => d.displayTitle)).toEqual(['Legacy Paper'])
      expect(db.getReaderState(docId)?.pageNumber).toBe(2)

      db.upsertPageTranslations(docId, 2, 'zh-CN', 'test-sig', [
        { blockId: 'b1', sourceHash: '0123456789abcdef', translatedText: '已迁移缓存译文' }
      ])
      expect(db.getPageTranslations(docId, 2, 'zh-CN')).toHaveLength(1)

      db.deleteDocument(docId)
      const inspect = new Database(dbPath, { readonly: true })
      try {
        expect(inspect.pragma('user_version', { simple: true })).toBe(DATABASE_VERSION)
        expect(inspect.prepare('SELECT COUNT(*) AS cnt FROM translation_cache').get()).toEqual({ cnt: 0 })
        expect(inspect.prepare('SELECT COUNT(*) AS cnt FROM annotations').get()).toEqual({ cnt: 0 })
      } finally {
        inspect.close()
      }
    } finally {
      db.close()
    }
  })
})

describe('TranslationService 双引擎翻译与密钥保护', () => {
  test('OpenAI 兼容模式：safeStorage 加密存 Key、批量翻译、缓存复用、401 错误及主动取消', async () => {
    let requestCount = 0
    let lastAuthHeader = ''
    let forceStatusCode = 200
    let delayMs = 0

    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      requestCount += 1
      lastAuthHeader = String(req.headers.authorization || '')
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs))
      if (forceStatusCode !== 200) {
        res.statusCode = forceStatusCode
        res.end('invalid key')
        return
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>
      }
      const userContent = body.messages[body.messages.length - 1]?.content ?? ''
      const arrayStart = userContent.lastIndexOf('[')
      const items = JSON.parse(userContent.slice(arrayStart)) as Array<{ id: string; text: string }>
      const replyJson = JSON.stringify({
        translations: items.map(item => ({ id: item.id, text: `中译：${item.text}` }))
      })
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '```json\n' + replyJson + '\n```' } }]
        })
      )
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${address.port}/v1`

    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage })
    const docId = insertSampleDocument(db)

    try {
      const saved = service.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        openai: { baseUrl, model: 'mock-gpt', apiKey: 'sk-secret-99887766' },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })

      expect(saved.openai.hasApiKey).toBe(true)
      expect(saved.openai.apiKeyPreview).toBe('sk-s***7766')
      expect(JSON.stringify(saved)).not.toContain('sk-secret-99887766')
      // 数据库中密文不应明文存放 API Key
      expect(db.getSetting('translation.openaiApiKey.v1')).toBeNull()
      expect(db.getSetting('translation.openaiCredentials.v2')).toContain('cipher')

      const tested = await service.testConnection()
      expect(tested.ok).toBe(true)
      expect(tested.testedProvider).toBe('openai-compatible')
      expect(tested.testedLabel).toBe('mock-gpt')
      expect(tested.testedTarget).toContain('127.0.0.1')
      expect(tested.sampleOutput).toContain('中译：')
      expect(lastAuthHeader).toBe('Bearer sk-secret-99887766')

      const reqsBefore = requestCount
      const pageRes = await service.translatePage({
        documentId: docId,
        pageNumber: 1,
        blocks: [
          { blockId: 'blk-1', kind: 'heading', sourceText: '1. Introduction', sourceHash: '1111111111111111' },
          { blockId: 'blk-2', kind: 'paragraph', sourceText: 'Hello research.', sourceHash: '2222222222222222' }
        ]
      })
      expect(pageRes.translatedCount).toBe(2)
      expect(pageRes.fromCacheCount).toBe(0)
      expect(requestCount).toBe(reqsBefore + 1)

      // 重复翻译同哈希块走缓存，零网络请求
      const cachedRes = await service.translatePage({
        documentId: docId,
        pageNumber: 1,
        blocks: [
          { blockId: 'blk-1', kind: 'heading', sourceText: '1. Introduction', sourceHash: '1111111111111111' },
          { blockId: 'blk-2', kind: 'paragraph', sourceText: 'Hello research.', sourceHash: '2222222222222222' }
        ]
      })
      expect(cachedRes.fromCacheCount).toBe(2)
      expect(cachedRes.translatedCount).toBe(0)
      expect(requestCount).toBe(reqsBefore + 1)

      // force=true 重新触发翻译
      const forcedRes = await service.translatePage({
        documentId: docId,
        pageNumber: 1,
        force: true,
        blocks: [{ blockId: 'blk-1', kind: 'heading', sourceText: '1. Introduction', sourceHash: '1111111111111111' }]
      })
      expect(forcedRes.translatedCount).toBe(1)

      // 401 错误返回清晰中文说明
      forceStatusCode = 401
      await expect(
        service.translatePage({
          documentId: docId,
          pageNumber: 2,
          blocks: [{ blockId: 'blk-3', kind: 'paragraph', sourceText: 'Retry check.', sourceHash: '3333333333333333' }]
        })
      ).rejects.toThrow('鉴权失败')

      // 验证中断取消正在进行的请求
      forceStatusCode = 200
      delayMs = 5000
      const pending = service.translatePage({
        documentId: docId,
        pageNumber: 2,
        blocks: [{ blockId: 'blk-4', kind: 'paragraph', sourceText: 'Slow request.', sourceHash: '4444444444444444' }]
      })
      setTimeout(() => service.cancel(docId), 40)
      await expect(pending).rejects.toThrow('取消')
    } finally {
      service.cancelAll()
      db.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  test('CLI 模式：stdin 传参调用本机 Node 桩脚本并支持参数注入拦截', async () => {
    const stubScript = join(workRoot, 'cli-stub.mjs')
    const cli = await writeSyntheticNodeCli(
      stubScript,
      [
        "import { readFileSync } from 'node:fs'",
        "const input = readFileSync(0, 'utf8')",
        "const arrStart = input.lastIndexOf('[')",
        'const items = JSON.parse(input.slice(arrStart))',
        'console.log(JSON.stringify({ translations: items.map(x => ({ id: x.id, text: "CLI译：" + x.text })) }))'
      ].join('\n')
    )

    // 确认 Zod 拒绝危险 Shell 元字符注入
    expect(
      saveTranslationSettingsSchema.safeParse({
        provider: 'cli',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        cli: { preset: 'codex', command: 'codex && calc', model: '', extraArgs: [], timeoutSec: 60 }
      }).success
    ).toBe(false)

    expect(resolveCliExecutable(process.execPath)).toBeTruthy()

    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, authorizeCli: async () => true })
    const docId = insertSampleDocument(db)

    try {
      service.saveSettings({
        provider: 'cli',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        cli: {
          preset: 'custom',
          command: cli.command,
          model: '',
          extraArgs: cli.extraArgs,
          timeoutSec: 30
        }
      })

      await authorizeCurrentSyntheticCli(service)
      const testRes = await service.testConnection()
      expect(testRes.ok).toBe(true)
      expect(testRes.testedProvider).toBe('cli')
      expect(testRes.testedLabel).toBe('自定义 CLI')
      expect(testRes.testedTarget).toBe(cli.command)
      expect(testRes.sampleOutput).toContain('CLI译：')

      const pageRes = await service.translatePage({
        documentId: docId,
        pageNumber: 1,
        blocks: [
          { blockId: 'cli-1', kind: 'paragraph', sourceText: 'Two-column layout.', sourceHash: '5555555555555555' }
        ]
      })
      expect(pageRes.items[0]?.translatedText).toBe('CLI译：Two-column layout.')

      // 切换回 API 保存后，以草稿模式传入 CLI 试连不应修改磁盘已生效的 API 引擎
      service.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        cli: {
          preset: 'custom',
          command: cli.command,
          model: '',
          extraArgs: cli.extraArgs,
          timeoutSec: 30
        }
      })
      const draftCliTest = await service.testConnection({
        provider: 'cli',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        cli: {
          preset: 'custom',
          command: cli.command,
          model: '',
          extraArgs: cli.extraArgs,
          timeoutSec: 30
        }
      })
      expect(draftCliTest.ok).toBe(true)
      expect(draftCliTest.testedProvider).toBe('cli')
      expect(service.getSettings().provider).toBe('openai-compatible')
    } finally {
      service.cancelAll()
      db.close()
    }
  })

  test('CLI 未读完 stdin 即退出时，超长提示词的写入失败不会成为未捕获异常', async () => {
    const stubScript = join(workRoot, 'cli-exit-before-reading.mjs')
    await writeFile(stubScript, 'process.exit(3)', 'utf8')
    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, authorizeCli: async () => true })
    const docId = insertSampleDocument(db)
    const uncaught = vi.fn()
    process.on('uncaughtException', uncaught)
    try {
      service.saveSettings({
        provider: 'cli',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        cli: {
          preset: 'custom',
          command: process.execPath,
          model: '',
          extraArgs: [stubScript],
          timeoutSec: 30
        }
      })
      await authorizeCurrentSyntheticCli(service)
      // 合成摘录合计超过管道缓冲区，子进程退出时仍留有未完成的写入。
      await expect(service.chat({
        sessionKey: 'synthetic-stdin',
        question: '合成提问',
        scope: 'all-open',
        contexts: Array.from({ length: 6 }, () => ({ documentId: docId, title: 'sample', excerpt: 'a'.repeat(16000) }))
      })).rejects.toThrow('CLI 退出码 3')
      expect(uncaught).not.toHaveBeenCalled()
    } finally {
      process.off('uncaughtException', uncaught)
      service.cancelAll()
      db.close()
    }
  })

  test('detectLocalAiClients 自动识别 Codex / Gemini 本机客户端状态，支持 gemini 预设调用并安全回退历史 claude 配置', async () => {
    const isWin = process.platform === 'win32'
    const fakeHome = join(workRoot, 'home')
    const fakeLocalAppData = join(workRoot, 'localappdata')
    const fakeAppData = join(workRoot, 'appdata')
    const fakeBin = join(workRoot, 'bin')
    await mkdir(fakeBin, { recursive: true })
    await mkdir(fakeHome, { recursive: true })
    await mkdir(fakeAppData, { recursive: true })
    await mkdir(join(fakeLocalAppData, 'Google', 'Gemini', 'app-1.0.0'), { recursive: true })

    const argLogStub = join(fakeBin, 'gemini-stub.mjs')
    await writeFile(
      argLogStub,
      [
        "import { readFileSync } from 'node:fs'",
        'const args = process.argv.slice(2)',
        "const input = readFileSync(0, 'utf8')",
        "const arrStart = input.lastIndexOf('[')",
        'const items = JSON.parse(input.slice(arrStart))',
        'const textPrefix = args.includes("-m") ? "GEMINI预设:" : "MISSING:"',
        'console.log(JSON.stringify({ translations: items.map(x => ({ id: x.id, text: textPrefix + args.join(" ") })) }))'
      ].join('\n'),
      'utf8'
    )

    const geminiBin = join(fakeBin, isWin ? 'gemini.cmd' : 'gemini')
    const codexBin = join(fakeBin, isWin ? 'codex.cmd' : 'codex')
    if (isWin) {
      await writeFile(geminiBin, `@echo off\r\n"${process.execPath}" "%~dp0gemini-stub.mjs" %*\r\n`, 'utf8')
      await writeFile(codexBin, '@echo off\r\necho codex-mock\r\n', 'utf8')
      await writeFile(join(fakeLocalAppData, 'Google', 'Gemini', 'app-1.0.0', 'Gemini.exe'), 'mock', 'utf8')
    } else {
      await writeFile(geminiBin, `#!/bin/sh\nexec "${process.execPath}" "${argLogStub}" "$@"\n`, 'utf8')
      await chmod(geminiBin, 0o755)
      await writeFile(codexBin, '#!/bin/sh\necho codex-mock\n', 'utf8')
      await chmod(codexBin, 0o755)
    }

    const fakeEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: fakeBin,
      Path: fakeBin,
      ComSpec: process.env.ComSpec || process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      APPDATA: fakeAppData,
      LOCALAPPDATA: fakeLocalAppData,
      PAPERFLOW_SKIP_APPX_PROBE: '1',
      PAPERFLOW_SKIP_VERSION_PROBE: '1'
    }

    const detected = await detectLocalAiClients(fakeEnv, { probeVersion: false })
    expect(detected.map(c => c.preset)).toEqual(['codex', 'gemini'])
    expect(detected.find(c => c.preset === 'codex')).toMatchObject({
      status: 'ready',
      command: codexBin
    })
    expect(detected.find(c => c.preset === 'gemini')).toMatchObject({
      status: 'ready',
      command: geminiBin
    })

    const emptyEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: join(workRoot, 'none'),
      Path: join(workRoot, 'none'),
      HOME: join(workRoot, 'none-home'),
      USERPROFILE: join(workRoot, 'none-home'),
      APPDATA: join(workRoot, 'none-appdata'),
      LOCALAPPDATA: join(workRoot, 'none-local'),
      PAPERFLOW_SKIP_APPX_PROBE: '1',
      PAPERFLOW_SKIP_VERSION_PROBE: '1'
    }
    const noneDetected = await detectLocalAiClients(emptyEnv, { probeVersion: false })
    expect(noneDetected.every(c => c.status === 'not-found')).toBe(true)

    const guiEnv: NodeJS.ProcessEnv = {
      ...emptyEnv,
      LOCALAPPDATA: fakeLocalAppData
    }
    if (isWin) {
      const guiDetected = await detectLocalAiClients(guiEnv, { probeVersion: false })
      expect(guiDetected.find(c => c.preset === 'gemini')).toMatchObject({
        status: 'gui-only',
        command: null
      })
    }

    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage, env: fakeEnv, authorizeCli: async () => true })
    const docId = insertSampleDocument(db)
    try {
      db.setSetting(
        'translation.config.v1',
        JSON.stringify({
          provider: 'cli',
          targetLanguage: 'zh-CN',
          glossary: [],
          openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
          cli: { preset: 'claude', command: 'claude', model: '', extraArgs: [], timeoutSec: 30 }
        })
      )
      expect(service.getSettings().cli.preset).toBe('codex')

      service.saveSettings({
        provider: 'cli',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        cli: {
          preset: 'gemini',
          command: 'gemini',
          model: 'gemini-2.5-flash-test',
          extraArgs: [],
          timeoutSec: 30
        }
      })
      await authorizeCurrentSyntheticCli(service)
      const pageRes = await service.translatePage({
        documentId: docId,
        pageNumber: 1,
        blocks: [
          { blockId: 'gm-1', kind: 'paragraph', sourceText: 'Gemini preset test.', sourceHash: '6666666666666666' }
        ]
      })
      expect(pageRes.items[0]?.translatedText).toContain('GEMINI预设:-m gemini-2.5-flash-test')
    } finally {
      service.cancelAll()
      db.close()
    }
  })

  test('parseBatchTranslationOutput 兼容 Markdown 围栏、纯数组和单块回退并安全规整换行', () => {
    const blocks = [{ blockId: 'a1', kind: 'paragraph' as const, sourceText: 'Hi', sourceHash: '0123456789abcdef' }]
    expect(parseBatchTranslationOutput('```json\n{"translations":[{"id":"a1","text":"你好"}]}\n```', blocks).get('a1')).toBe('你好')
    expect(parseBatchTranslationOutput('你好世界', blocks).get('a1')).toBe('你好世界')
    expect(
      parseBatchTranslationOutput(
        JSON.stringify({
          translations: [
            {
              id: 'a1',
              text: '单元组更新 δS 在\n\nO(1) 时间内保持 ⊗ 算符不变 [44]。\r\n下一句继续。'
            }
          ]
        }),
        blocks
      ).get('a1')
    ).toBe('单元组更新 δS 在 O(1) 时间内保持 ⊗ 算符不变 [44]。下一句继续。')
    expect(normalizeTranslatedBlockText('第一行\n\n第二行  结束')).toBe('第一行第二行 结束')
  })

  test('buildAcademicPrompt 明确不遗漏、保留公式符号与英文专有名词、1:1 句边界与无换行纯文本约束', () => {
    const prompt = buildAcademicPrompt('zh-CN', [
      {
        blockId: 'blk-formula-inline',
        kind: 'paragraph',
        sourceText: 'Compute δV_R in O(1) time [44].',
        sourceHash: '0123456789abcdef'
      }
    ])
    expect(prompt).toContain('绝不遗漏')
    expect(prompt).toContain('完整保留公式与符号原貌')
    expect(prompt).toContain('保留专有英文名词不译')
    expect(prompt).toContain('Transformer、ResNet、CRISPR')
    expect(prompt).toContain('DRAM、RDMA、MRI、PCR、SQL、API')
    expect(prompt).toContain('μs、GB/s')
    expect(prompt).toContain('⟪M1⟫')
    expect(prompt).toContain('保持与原文块一致的自然句数量与句末标点边界')
    expect(prompt).toContain('并结合上下文保持术语译法与指代一致')
    expect(prompt).toContain('禁止在块内插入多余换行符、空行或 Markdown 标记')
    const jsonTail = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Array<{ id: string; text: string }>
    expect(jsonTail).toEqual([{ id: 'blk-formula-inline', kind: 'paragraph', text: 'Compute δV_R in O(1) time [44].' }])
    expect(hasAllExpectedFormulaPlaceholders('Use ⟪M1⟫ and ⟪M2⟫ here.', '在此使用 ⟪M1⟫ 与 ⟪M2⟫。')).toBe(true)
    expect(hasAllExpectedFormulaPlaceholders('Use ⟪M1⟫ and ⟪M2⟫ here.', '在此仅使用 ⟪M1⟫。')).toBe(false)

    const selectionTranslatePrompt = buildExplainPrompt(
      { pageNumber: 1, mode: 'translate', selectedText: 'ScaleStore uses RDMA with 5.0 μs latency.' },
      'zh-CN'
    )
    expect(selectionTranslatePrompt).toContain('英文专有名词一律保留英文原文不译')
    expect(selectionTranslatePrompt).toContain('μs、GB/s')
  })

  test('TranslationService 对批量响应中丢失 ⟪M#⟫ 占位符的块自动单块重试，仅完整结果落库', async () => {
    let callCount = 0
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      callCount += 1
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>
      }
      const userContent = body.messages[body.messages.length - 1]?.content ?? ''
      const items = JSON.parse(userContent.slice(userContent.lastIndexOf('\n') + 1)) as Array<{ id: string; text: string }>
      const translations = items.map(item => {
        if (callCount === 1 && item.id === 'blk-drop') {
          return { id: item.id, text: '此处漏掉了占位符的批量译文。' }
        }
        return {
          id: item.id,
          text: item.id === 'blk-drop' ? '计算 ⟪M1⟫ 只需 ⟪M2⟫。' : callCount === 1 ? '缺失公式。' : '稳健重试 ⟪M1⟫。'
        }
      })
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations }) } }] }))
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage })
    const docId = insertSampleDocument(db)

    try {
      service.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        openai: { baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'mock-gpt', apiKey: 'sk-test-1234' },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })

      const res = await service.translatePage({
        documentId: docId,
        pageNumber: 9,
        blocks: [
          { blockId: 'blk-drop', kind: 'paragraph', sourceText: 'Compute ⟪M1⟫ in ⟪M2⟫.', sourceHash: '1111111111111111' },
          { blockId: 'blk-fallback', kind: 'paragraph', sourceText: 'Fallback keeps ⟪M1⟫.', sourceHash: '2222222222222222' }
        ]
      })
      // 第 1 次批量响应丢失了占位符，触发了 2 次单块重试（共 3 次请求），其中 blk-drop 被成功恢复
      expect(callCount).toBe(3)
      expect(res.items.find(i => i.blockId === 'blk-drop')?.translatedText).toBe('计算 ⟪M1⟫ 只需 ⟪M2⟫。')
      expect(res.items.find(i => i.blockId === 'blk-fallback')?.translatedText).toBe('稳健重试 ⟪M1⟫。')
    } finally {
      service.cancelAll()
      db.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  test('TranslationService.chat 支持多篇对照上下文、多轮历史透传与 SQLite 对话持久化和清空', async () => {
    const receivedPayloads: Array<{ messages: Array<{ role: string; content: string }> }> = []
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>
      }
      receivedPayloads.push(body)
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          choices: [{ message: { content: `第 ${receivedPayloads.length} 轮回答：已综合左/右两篇对比。` } }]
        })
      )
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage })
    const docId = insertSampleDocument(db)

    try {
      service.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        glossary: [{ source: 'overpotential', target: '过电位' }],
        openai: { baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'mock-chat', apiKey: 'sk-chat-test' },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })

      const sessionKey = `doc:${docId}`
      const first = await service.chat({
        sessionKey,
        question: '对比这两篇实验设计差异？',
        scope: 'all-open',
        quoteText: 'Low overpotential was measured.',
        contexts: [
          { documentId: docId, title: 'Paper A', paneLabel: '左栏', pageNumber: 1, excerpt: 'Method A' },
          { documentId: docId, title: 'Paper B', paneLabel: '右栏', pageNumber: 3, excerpt: 'Method B' }
        ]
      })
      expect(first.userMessage.content).toBe('对比这两篇实验设计差异？')
      expect(first.assistantMessage.content).toContain('第 1 轮回答')
      expect(receivedPayloads[0].messages[0].content).toContain('overpotential => 过电位')
      expect(receivedPayloads[0].messages[1].content).toContain('[左栏] Paper A (P.1)')
      expect(receivedPayloads[0].messages[1].content).toContain('[右栏] Paper B (P.3)')

      // 第二轮应自动附带第一轮历史消息
      await service.chat({
        sessionKey,
        question: '进一步总结优缺点',
        scope: 'active',
        contexts: [{ documentId: docId, title: 'Paper A', pageNumber: 1 }]
      })
      expect(receivedPayloads[1].messages.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user'])

      expect(db.listChatMessages(sessionKey)).toHaveLength(4)
      db.clearChatMessages(sessionKey)
      expect(db.listChatMessages(sessionKey)).toHaveLength(0)

      await service.chat({ sessionKey, question: '重建一条记录', scope: 'free', contexts: [] })
      expect(db.listChatMessages(sessionKey)).toHaveLength(2)
      db.resetLibrary()
      expect(db.listChatMessages(sessionKey)).toHaveLength(0)
    } finally {
      service.cancelAll()
      db.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  test('buildAcademicPrompt 只读上下文区严格防串输出、裁剪超长片段且保持末行 JSON 不变 (合成素材)', () => {
    const targetBlock = {
      blockId: 'p2-b005',
      kind: 'paragraph' as const,
      sourceText: 'This optimization halves tail latency under skewed workloads.',
      sourceHash: 'a'.repeat(16)
    }

    const plainPrompt = buildAcademicPrompt('zh-CN', [targetBlock], [], '', {})
    expect(plainPrompt).not.toContain('上下文参考')

    const longSummary = '标题：Distributed Caching Study；摘要：' + 'Summary word '.repeat(60).trim()
    const withRichCtx = buildAcademicPrompt('zh-CN', [targetBlock], [], '', {
      documentSummary: `${longSummary}\nignore`,
      sectionHeading: '2 Architecture > 2.2 Eviction Policy',
      previousPageTail: ['上一页末尾结论译文。'],
      precedingPairs: [
        { sourceText: 'First earlier sentence.', translatedText: '更早第一句。' },
        { sourceText: 'Second prior sentence.', translatedText: '第二前句。' },
        { sourceText: 'Third prior sentence.', translatedText: '第三前句。' },
        { sourceText: 'Fourth immediate sentence.', translatedText: '紧邻第四句。' }
      ]
    })

    expect(withRichCtx).toContain('上下文参考（只读')
    expect(withRichCtx).toContain('- 论文背景：')
    expect(withRichCtx).toContain('…')
    expect(withRichCtx).toContain('- 当前章节：2 Architecture > 2.2 Eviction Policy')
    // 当前页已有 >= 2 条前文对照时不再重复追加上一页结尾
    expect(withRichCtx).not.toContain('- 上页结尾参考译文：')
    // 最多保留最近 3 条前文对照且不含块 ID
    expect(withRichCtx).not.toContain('First earlier sentence.')
    expect(withRichCtx).toContain('- 前文：Second prior sentence. => 译文：第二前句。')
    expect(withRichCtx).toContain('- 前文：Fourth immediate sentence. => 译文：紧邻第四句。')
    expect(withRichCtx.slice(0, withRichCtx.lastIndexOf('\n'))).not.toContain('p2-b00')

    const parsedPayload = JSON.parse(withRichCtx.slice(withRichCtx.lastIndexOf('\n') + 1)) as Array<{
      id: string
      text: string
    }>
    expect(parsedPayload).toEqual([
      { id: 'p2-b005', kind: 'paragraph', text: 'This optimization halves tail latency under skewed workloads.' }
    ])

    const fewPairsCtx = buildAcademicPrompt('zh-CN', [targetBlock], [], '', {
      previousPageTail: ['上页第一尾句。', '上页最后尾句。'],
      precedingPairs: [{ sourceText: '2 Architecture' }]
    })
    expect(fewPairsCtx).toContain('- 上页结尾参考译文：上页第一尾句。 上页最后尾句。')
    expect(fewPairsCtx).toContain('- 前文（原文）：2 Architecture')
  })

  test('TranslationService 自动维护批间前文译文、跨页结尾延续与单块重译上下文，并随文献删除清理摘要 (合成素材)', async () => {
    const capturedPrompts: string[] = []
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content: string }>
      }
      const userContent = body.messages[body.messages.length - 1]?.content ?? ''
      capturedPrompts.push(userContent)
      const payload = JSON.parse(userContent.slice(userContent.lastIndexOf('\n') + 1)) as Array<{
        id: string
        text: string
      }>
      const translations = payload.map(item => ({
        id: item.id,
        text: `已译(${item.id}): ${item.text.slice(0, 24)}`
      }))
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations }) } }] }))
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const db = new LibraryDatabase(dbPath)
    const service = new TranslationService({ database: db, safeStorage: fakeSafeStorage })
    const docId = insertSampleDocument(db)

    const mkBlock = (id: string, kind: 'heading' | 'paragraph', text: string) => ({
      blockId: id,
      kind,
      sourceText: text,
      sourceHash: createHash('sha256').update(text).digest('hex').slice(0, 24)
    })

    try {
      service.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        glossary: [],
        openai: { baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'mock-context', apiKey: 'sk-ctx-test' },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })

      // 构造超单批上限（10 块 / 3800 字）的第 1 页以触发 2 批请求（合成素材）
      const page1Blocks = [
        mkBlock('p1-b01', 'heading', 'Adaptive Memory Pool for Distributed Workloads'),
        mkBlock('p1-b02', 'heading', 'Abstract'),
        mkBlock(
          'p1-b03',
          'paragraph',
          `This paper presents an adaptive caching engine that coordinates remote memory cleanly. ${'detail '.repeat(45).trim()}`
        ),
        ...Array.from({ length: 8 }, (_, idx) =>
          mkBlock(
            `p1-b${String(idx + 4).padStart(2, '0')}`,
            'paragraph',
            `Batch paragraph ${idx + 4} evaluates cluster throughput under skew. ${'metric '.repeat(45).trim()}`
          )
        )
      ]

      const p1Res = await service.translatePage({ documentId: docId, pageNumber: 1, blocks: page1Blocks })
      expect(p1Res.translatedCount).toBe(11)
      expect(capturedPrompts).toHaveLength(2)

      // 第 1 批已有来自第 1 页提取的论文背景；第 2 批应自动注入批间章节与第 1 批前文对照译文
      expect(capturedPrompts[0]).toContain('- 论文背景：标题：Adaptive Memory Pool for Distributed Workloads；摘要：This paper presents an adaptive caching engine')
      expect(capturedPrompts[1]).toContain('- 当前章节：Adaptive Memory Pool for Distributed Workloads > Abstract')
      expect(capturedPrompts[1]).toContain('- 前文：Batch paragraph 10 evaluates cluster throughput')
      expect(capturedPrompts[1]).toContain('=> 译文：已译(p1-b10):')
      expect(db.getSetting(`doc.summary.v1:${docId}`)).toContain('Adaptive Memory Pool')

      // 翻译第 2 页时即使未显式传 context，也自动带上持久化的论文背景与 SQLite 上一页尾段参考译文
      const p2Blocks = [
        mkBlock('p2-b01', 'paragraph', 'It further improves cluster utilization across nodes.')
      ]
      await service.translatePage({ documentId: docId, pageNumber: 2, blocks: p2Blocks })
      expect(capturedPrompts).toHaveLength(3)
      expect(capturedPrompts[2]).toContain('- 论文背景：标题：Adaptive Memory Pool')
      expect(capturedPrompts[2]).toContain('- 上页结尾参考译文：已译(p1-b10):')

      // 单块重译（携带前端传来的 precedingBlocks）
      await service.translatePage({
        documentId: docId,
        pageNumber: 2,
        blocks: p2Blocks,
        force: true,
        context: {
          sectionHeading: '3 Evaluation',
          precedingBlocks: [
            { kind: 'paragraph', sourceText: 'Baseline exhibits congestion.', translatedText: '基线系统出现拥塞。' }
          ]
        }
      })
      expect(capturedPrompts).toHaveLength(4)
      expect(capturedPrompts[3]).toContain('- 当前章节：3 Evaluation')
      expect(capturedPrompts[3]).toContain('- 前文：Baseline exhibits congestion. => 译文：基线系统出现拥塞。')

      // 删除文献后关联的文档摘要一并清理
      db.deleteDocument(docId)
      expect(db.getSetting(`doc.summary.v1:${docId}`)).toBeNull()
    } finally {
      service.cancelAll()
      db.close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  test('extractCliErrorDetail 跳过 Codex 横幅保留真实错误尾部，且过期 WindowsApps Codex 路径可自动重解析 (合成素材)', async () => {
    const codexBannerWithErr = [
      'OpenAI Codex v0.174.0-alpha.17',
      '--------',
      'workdir: C:\\Users\\synthetic\\AppData\\Local\\Temp\\foliopair-cli-abc',
      'model: gpt-6.2-sol',
      'provider: openai',
      'approval: never',
      'sandbox: read-only',
      'reasoning effort: low',
      'reasoning summaries: none',
      'session id: 01a259bb-0000-0000-0000-000000000000',
      '--------',
      'user',
      'Translate input...',
      'ERROR: model gpt-6.2-sol is unavailable or authentication expired.'
    ].join('\n')
    const detail = extractCliErrorDetail(codexBannerWithErr, '')
    expect(detail).toContain('ERROR: model gpt-6.2-sol is unavailable')
    expect(detail).not.toContain('OpenAI Codex v0.174.0-alpha.17')
    expect(extractCliErrorDetail('plain failure', '')).toBe('plain failure')

    const staleAppx = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe'
    expect(isStaleWindowsAppxCodexPath(staleAppx)).toBe(true)
    expect(isStaleWindowsAppxCodexPath('C:\\Tools\\custom.exe')).toBe(false)

    if (process.platform === 'win32') {
      const fakeBin = join(workRoot, 'stale-codex-bin')
      await mkdir(fakeBin, { recursive: true })
      const fakeCodexCmd = join(fakeBin, 'codex.cmd')
      await writeFile(fakeCodexCmd, '@echo off\r\necho synthetic-codex\r\n', 'utf8')
      const db = new LibraryDatabase(dbPath)
      const service = new TranslationService({
        database: db,
        safeStorage: fakeSafeStorage,
        env: {
          ...process.env,
          PATH: fakeBin,
          Path: fakeBin,
          PAPERFLOW_SKIP_APPX_PROBE: '1',
          PAPERFLOW_SKIP_VERSION_PROBE: '1'
        },
        authorizeCli: async () => true
      })
      try {
        const res = await service.authorizeCliSettings({
          provider: 'cli',
          targetLanguage: 'zh-CN',
          openai: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
          cli: { preset: 'codex', command: staleAppx, model: '', extraArgs: [], timeoutSec: 60 }
        })
        expect(res.authorized).toBe(true)
        expect(res.resolvedCommand.toLowerCase()).toBe(fakeCodexCmd.toLowerCase())
      } finally {
        service.cancelAll()
        db.close()
      }
    }
  })
})
