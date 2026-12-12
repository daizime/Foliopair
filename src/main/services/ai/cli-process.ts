import { spawn, type ChildProcess } from 'node:child_process'

export function quoteCmdToken(token: string): string {
  if (/[\r\n&|<>^%"]/.test(token)) {
    throw new Error('命令行参数包含不支持的控制或特殊字符。')
  }
  return `"${token}"`
}

export function terminateProcessTree(child: ChildProcess): void {
  if (child.killed || child.exitCode !== null) return
  if (process.platform === 'win32' && typeof child.pid === 'number' && Number.isInteger(child.pid) && child.pid > 0) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.once('error', () => {
        try {
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
      })
      return
    } catch {
      // 回退常规 kill
    }
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // ignore
  }
}
