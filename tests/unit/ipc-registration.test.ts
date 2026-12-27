import { beforeEach, expect, test, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newBook } from '../../src/renderer/src/features/study/research-tools'
import type { ResearchBook } from '../../src/shared/research'
import { registerIpc } from '../../src/main/ipc'
import { LibraryDatabase, QUICK_TRANSLATE_CACHE_KEY } from '../../src/main/services/database'
import { QuickTranslateService } from '../../src/main/services/quick-translate-service'
import { CHANNELS } from '../../src/shared/contracts'
import { TranslationPageError, unwrapTranslation } from '../../src/shared/translation-failure'

// 合成窗口和服务，仅替换 Electron 边界，执行真实的通道注册和参数校验。
const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>())
const showSaveDialog = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  dialog: { showSaveDialog },
  app: { isPackaged: true },
  ipcMain: {
    handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) {
      if (handlers.has(channel)) throw new Error('重复注册 ' + channel)
      handlers.set(channel, handler)
    }
  }
}))

const frame = { url: 'app://bundle/index.html' }
const sender = { mainFrame: frame }
const event = { sender, senderFrame: frame }
const listDocuments = vi.fn(() => ['synthetic'])
const readPdfBytes = vi.fn()
const translatePage = vi.fn()
const cancelPageTranslations = vi.fn()
const cancel = vi.fn()
const id = '7032e17b-63f2-4eed-8c42-a52e2b6842b5'
async function invoke(channel: string, source: unknown, ...args: unknown[]): Promise<unknown> {
  const handle = handlers.get(channel)
  if (!handle) throw new Error('未注册 ' + channel)
  return handle(source, ...args)
}

beforeEach(() => {
  handlers.clear()
  vi.clearAllMocks()
  const window = { webContents: sender } as unknown as BrowserWindow
  const cleanupTemporaryDocuments = (onRemoved: (docId: string) => void) => { onRemoved(id) }
  const services = [
    () => window, { listDocuments }, { readPdfBytes, cleanupTemporaryDocuments },
    { translatePage, cancelPageTranslations, cancel }, {}, {}, {}, {}, {}
  ]
  registerIpc(...services as unknown as Parameters<typeof registerIpc>)
})

test('所有请求通道仅注册一次，四个只读推送事件不接受调用', () => {
  const events = new Set<string>([CHANNELS.aiChatStream, CHANNELS.translationProgress, CHANNELS.protocolOpenUrl, CHANNELS.webTabEvent])
  expect([...handlers.keys()].sort()).toEqual(Object.values(CHANNELS).filter(name => !events.has(name)).sort())
})

test('原文索引不接受文件路径、越界或重复页和过大批次', async () => {
  await expect(invoke(CHANNELS.getOriginalIndex, event, '../text.pdf')).rejects.toThrow('请求参数无效')
  const page = { pageNumber: 1, text: '合成原文' }
  for (const pages of [
    [], [page, page], [{ ...page, pageNumber: 2 }], [{ ...page, path: 'x.pdf' }],
    [{ ...page, text: 'x'.repeat(1_000_001) }], [{ ...page, text: 'a\0b' }]
  ]) {
    await expect(invoke(CHANNELS.indexOriginalPages, event, { documentId: id, pageCount: 1, pages }))
      .rejects.toThrow('请求参数无效')
  }
})

test('只允许受信窗口主框架调用，拒绝同源子框架、外部页面及其他窗口', async () => {
  const foreignFrame = { url: 'https://example.invalid/' }
  await expect(invoke(CHANNELS.listDocuments, { ...event, senderFrame: { ...frame } })).rejects.toThrow('拒绝')
  await expect(invoke(CHANNELS.listDocuments, { ...event, sender: { ...sender } })).rejects.toThrow('拒绝')
  const oldUrl = frame.url
  try {
    frame.url = foreignFrame.url
    await expect(invoke(CHANNELS.listDocuments, event)).rejects.toThrow('拒绝')
  } finally {
    frame.url = oldUrl
  }
  expect(listDocuments).not.toHaveBeenCalled()
  await expect(invoke(CHANNELS.listDocuments, event)).resolves.toEqual(['synthetic'])
})

test('无效文献编号在文件服务之前被拒绝', async () => {
  await expect(invoke(CHANNELS.readPdfBytes, event, 'invalid-id')).rejects.toThrow('请求参数无效')
  expect(readPdfBytes).not.toHaveBeenCalled()
})

test('异步窗口命令与同步调用统一拒绝多余或错误参数', async () => {
  await expect(invoke(CHANNELS.importPdf, event, 'unexpected')).rejects.toThrow('请求参数无效')
  await expect(invoke(CHANNELS.translatePage, event, {})).rejects.toThrow('请求参数无效')
  expect(translatePage).not.toHaveBeenCalled()
})

test('翻译失败只传代码与消息，取消和内容问题不依赖中文措辞', async () => {
  const input = {
    documentId: id, pageNumber: 1,
    blocks: [{ blockId: 'a', sourceText: 'Synthetic', sourceHash: '0'.repeat(16), kind: 'paragraph' }]
  }
  for (const code of ['CANCELLED', 'INVALID_CONTENT'] as const) {
    translatePage.mockRejectedValueOnce(new TranslationPageError(code, 'synthetic'))
    const reply = await invoke(CHANNELS.translatePage, event, input)
    const expected = { ok: false, code, message: 'synthetic' } as const
    expect(reply).toEqual(expected)
    expect(() => unwrapTranslation(structuredClone(expected))).toThrowError(expect.objectContaining({ code }))
  }
  translatePage.mockRejectedValueOnce(new Error('HTTP 429'))
  await expect(invoke(CHANNELS.translatePage, event, input)).rejects.toThrow('HTTP 429')
})

test('停止翻译和清除临时文献的取消范围不同', async () => {
  await invoke(CHANNELS.cancelTranslation, event, id)
  expect(cancelPageTranslations).toHaveBeenCalledWith(id)
  expect(cancel).not.toHaveBeenCalled()
  await invoke(CHANNELS.clearTemporaryDocuments, event)
  expect(cancel).toHaveBeenCalledExactlyOnceWith(id)
})

test('合成划词记录在重置时不可重建，重置后内存和 SQLite 都没有原文', async () => {
  handlers.clear()
  const db = new LibraryDatabase(':memory:')
  const httpRequest = vi.fn(async () => Response.json({
    responseStatus: 200, responseData: { translatedText: '合成译文' }
  }))
  const service = new QuickTranslateService({ database: db, httpRequest })
  let resume!: () => void
  const pending = new Promise<void>(resolve => { resume = resolve })
  const services = [
    () => ({ webContents: sender }), db,
    { resetLibrary: async () => { await pending; return db.resetLibrary() } },
    undefined, undefined, undefined, undefined, undefined, service
  ]
  registerIpc(...services as unknown as Parameters<typeof registerIpc>)
  const query = { text: 'Synthetic reset sample.', mode: 'sentence' as const }
  try {
    service.saveSettings({ enabled: true, onlineEnabled: true, preferredSource: 'mymemory' })
    await invoke(CHANNELS.quickTranslate, event, query)
    expect(db.getSetting(QUICK_TRANSLATE_CACHE_KEY)).toContain('synthetic reset sample')
    service.saveSettings({ enabled: true, onlineEnabled: false, preferredSource: 'mymemory' })
    const reset = invoke(CHANNELS.resetLibrary, event)
    await expect(invoke(CHANNELS.quickTranslate, event, query)).rejects.toThrow('清空文献库')
    await expect(invoke(CHANNELS.saveResearchBook, event, newBook())).rejects.toThrow('清空文献库')
    resume()
    await reset
    expect(db.getSetting(QUICK_TRANSLATE_CACHE_KEY)).toBeNull()
    for (const instance of [service, new QuickTranslateService({ database: db, httpRequest })]) {
      expect(instance.getSettings().preferredSource).toBe('mymemory')
      expect((await instance.lookup(query)).offlineOnlyBlocked).toBe(true)
    }
    expect(httpRequest).toHaveBeenCalledTimes(1)
  } finally {
    resume()
    db.close()
  }
})

test('备份科研主题仅接受显式布尔值和原有的空参数', async () => {
  await expect(invoke(CHANNELS.exportBackup, event, 'true')).rejects.toThrow('请求参数无效')
  await expect(invoke(CHANNELS.exportBackup, event, true, '路径')).rejects.toThrow('请求参数无效')
  for (const args of [[], [false], [true]]) {
    showSaveDialog.mockResolvedValueOnce({ canceled: true })
    await expect(invoke(CHANNELS.exportBackup, event, ...args)).resolves.toMatchObject({ canceled: true })
  }
  expect(showSaveDialog.mock.calls.map(call => call[1].title)).toEqual([
    '导出文献库一键备份包', '导出文献库一键备份包', '导出备份（含科研主题、笔记与摘录）'
  ])
})

test('科研导出不接受渲染进程路径，确认窗口返回后重新核对版本，写入合成目录', async () => {
  handlers.clear()
  const db = new LibraryDatabase(':memory:')
  const dir = await mkdtemp(join(tmpdir(), 'foliopair-research-export-'))
  const filePath = join(dir, 'synthetic.md')
  const services = [() => ({ webContents: sender }), db, {}]
  registerIpc(...services as unknown as Parameters<typeof registerIpc>)
  try {
    const input = { ...newBook(), title: '合成/主题', notes: '模拟笔记' }
    await expect(invoke(CHANNELS.saveResearchBook, { ...event, senderFrame: { ...frame } }, input)).rejects.toThrow('拒绝')
    const saved = await invoke(CHANNELS.saveResearchBook, event, input) as ResearchBook
    expect(await invoke(CHANNELS.loadResearchBook, event, saved.id)).toEqual(saved)
    const call = (...args: unknown[]) => invoke(CHANNELS.exportResearchBook, event, saved.id, saved.revision, ...args)
    await expect(call('md', filePath)).rejects.toThrow('请求参数无效')
    await expect(call('pdf')).rejects.toThrow('请求参数无效')
    expect(showSaveDialog).not.toHaveBeenCalled()
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath })
    await expect(call('md')).resolves.toEqual({ canceled: true })
    expect(showSaveDialog.mock.calls[0][1].defaultPath).toBe('Foliopair-合成_主题.md')
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    await expect(call('csv')).rejects.toThrow('扩展名')
    expect(await readdir(dir)).toEqual([])
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath })
    await expect(call('md')).resolves.toEqual({ canceled: false, fileName: 'synthetic.md' })
    const written = await readFile(filePath, 'utf8')
    expect(written).toContain('模拟笔记')
    showSaveDialog.mockImplementationOnce(async () => {
      db.research.save({ ...saved, notes: '已在另一处修改' })
      return { canceled: false, filePath }
    })
    await expect(call('md')).rejects.toThrow('变化')
    expect(await readFile(filePath, 'utf8')).toBe(written)
  } finally {
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
