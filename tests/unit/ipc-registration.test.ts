import { beforeEach, expect, test, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { registerIpc } from '../../src/main/ipc'
import { CHANNELS } from '../../src/shared/contracts'
import { TranslationPageError, unwrapTranslation } from '../../src/shared/translation-failure'

// 合成窗口和服务，仅替换 Electron 边界，执行真实的通道注册和参数校验。
const handlers = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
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
