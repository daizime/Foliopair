import type { EventEmitter } from 'node:events'
import { expect, test, vi } from 'vitest'
import { createWindow } from '../../src/main/window'

// 仅模拟主窗口事件与系统对话框。没有启动 Electron 或打开真实窗口。
const choose = vi.hoisted(() => vi.fn())
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class SyntheticWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setVisualZoomLevelLimits: async () => {},
      setWindowOpenHandler: vi.fn(),
      executeJavaScript: vi.fn(async () => [])
    })
    close = vi.fn()
    setMenuBarVisibility() {}
    isDestroyed() { return false }
    async loadURL() { this.emit('ready-to-show') }
    show() {}
  }
  return {
    app: { isPackaged: true }, BrowserWindow: SyntheticWindow, dialog: { showMessageBoxSync: choose },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1200, height: 900 } }) },
    Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() }
  }
})

test('放弃修改必须明确选择，继续编辑后再次关闭仍先保存阅读进度', async () => {
  vi.useFakeTimers()
  try {
    const canceled = vi.fn()
    const win = await createWindow(undefined, 'light', canceled)
    const events = win as unknown as EventEmitter
    const contents = win.webContents as unknown as EventEmitter
    const first = { preventDefault: vi.fn() }
    events.emit('close', first)
    await vi.advanceTimersByTimeAsync(1)
    expect(first.preventDefault).toHaveBeenCalledOnce()
    expect(win.close).toHaveBeenCalledOnce()
    const unload = { preventDefault: vi.fn() }
    choose.mockReturnValueOnce(0)
    contents.emit('will-prevent-unload', unload)
    expect(choose.mock.calls[0][1]).toMatchObject({ defaultId: 0, cancelId: 0, buttons: ['继续编辑', '放弃修改并离开'] })
    expect(unload.preventDefault).not.toHaveBeenCalled()
    expect(canceled).toHaveBeenCalledOnce()
    events.emit('close', first)
    await vi.advanceTimersByTimeAsync(1)
    expect(win.webContents.executeJavaScript).toHaveBeenCalledTimes(2)
    expect(win.close).toHaveBeenCalledTimes(2)
    choose.mockReturnValueOnce(1)
    contents.emit('will-prevent-unload', unload)
    expect(unload.preventDefault).toHaveBeenCalledOnce()
    expect(canceled).toHaveBeenCalledOnce()
    events.emit('close', first)
    expect(first.preventDefault).toHaveBeenCalledTimes(2)
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})
