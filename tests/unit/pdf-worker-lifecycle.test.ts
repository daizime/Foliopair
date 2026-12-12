import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { loadPdf } from '../../src/renderer/src/features/reader/pdf-engine'

// 仅在异常路径单测中使用合成 Worker 和任务。真实 Worker 由桌面阅读器测试覆盖。
const mocks = vi.hoisted(() => ({
  create: vi.fn(), getDocument: vi.fn(), destroyWorker: vi.fn(), terminate: vi.fn(), destroyTask: vi.fn()
}))
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {}, PDFWorker: { create: mocks.create }, getDocument: mocks.getDocument, TextLayer: class {}
}))
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: 'synthetic.worker.js' }))

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('document', { baseURI: 'app://bundle/index.html' })
  vi.stubGlobal('Worker', class { terminate = mocks.terminate })
  mocks.create.mockReturnValue({ destroy: mocks.destroyWorker })
  mocks.getDocument.mockReturnValue({ promise: Promise.resolve(), destroy: mocks.destroyTask })
})
afterEach(() => vi.unstubAllGlobals())

test.each(['create', 'getDocument'] as const)('初始化 %s 同步失败时也终止原生 Worker', step => {
  mocks[step].mockImplementationOnce(() => { throw new Error('synthetic startup failure') })
  expect(() => loadPdf(new Uint8Array())).toThrow('synthetic startup failure')
  expect(mocks.terminate).toHaveBeenCalledOnce()
  expect(mocks.destroyWorker).toHaveBeenCalledTimes(step === 'create' ? 0 : 1)
})

test.each(['destroyTask', 'destroyWorker'] as const)('清理 %s 失败时释放端口，重复清理等待同一结果', async step => {
  mocks[step].mockImplementationOnce(() => { throw new Error('synthetic teardown failure') })
  const handle = loadPdf(new Uint8Array())
  const first = handle.destroy()
  expect(handle.destroy()).toBe(first)
  await expect(first).rejects.toThrow('synthetic teardown failure')
  expect(mocks.terminate).toHaveBeenCalledOnce()
  expect(mocks.destroyTask).toHaveBeenCalledOnce()
  expect(mocks.destroyWorker).toHaveBeenCalledOnce()
})
