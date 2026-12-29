import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test, vi } from 'vitest'
import { renderTranslationHtmlToPdfBuffer } from '../../src/main/services/translation-export'

const requestHook = vi.hoisted(() => vi.fn())
const loadFile = vi.hoisted(() => vi.fn(async (path: string) => realpathSync.native(path)))
vi.mock('node:os', async importOriginal => {
  const os = await importOriginal<typeof import('node:os')>()
  return { ...os, tmpdir: vi.fn(os.tmpdir) }
})
vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
      webRequest: { onBeforeRequest: requestHook }
    })
  },
  BrowserWindow: class {
    webContents = { on() {}, setWindowOpenHandler() {}, printToPDF: async () => Buffer.from('synthetic') }
    loadFile = loadFile
    isDestroyed() { return false }
    destroy() {}
  }
}))

test('导出 PDF 时仅放行临时目录别名解析后的本次 HTML，导出后清理文件与拦截器', async () => {
  // 用合成目录别名模拟 Windows 8.3 短路径与 Chromium 规范路径的差异。仅窗口与打印接口为桩。
  const root = mkdtempSync(join(tmpdir(), 'foliopair-pdf-test-'))
  try {
    const real = join(root, 'synthetic long path')
    const alias = join(root, 'SYNTH~1')
    mkdirSync(real)
    symlinkSync(real, alias, 'junction')
    vi.mocked(tmpdir).mockReturnValue(alias)
    await renderTranslationHtmlToPdfBuffer('<p>合成译文</p>')

    const canonicalPath = await loadFile.mock.results[0].value
    const url = pathToFileURL(canonicalPath).href
    const check = requestHook.mock.calls[0][0]
    const inspect = (url: string): boolean => {
      const reply = vi.fn()
      check({ url }, reply)
      return reply.mock.calls[0][0].cancel
    }
    expect(inspect(url)).toBe(false)
    expect(inspect(new URL('other.html', url).href)).toBe(true)
    expect(inspect(url + '?other')).toBe(true)
    expect(inspect('https://example.invalid/export.html')).toBe(true)
    expect(requestHook).toHaveBeenLastCalledWith(null)
    expect(existsSync(canonicalPath)).toBe(false)
  } finally {
    vi.mocked(tmpdir).mockReset()
    rmSync(root, { recursive: true, force: true })
  }
})
