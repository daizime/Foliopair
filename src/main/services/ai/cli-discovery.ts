import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import type { DetectedLocalAiClient } from '../../../shared/contracts'
import type { CliConfiguration } from '../translation-cli-authorization'
import { quoteCmdToken, terminateProcessTree } from './cli-process'

function isExecutableFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile()
  } catch {
    return false
  }
}

/**
 * 纯文件系统扫描 PATH / 标准 Node 工具路径及常见本机客户端安装目录解析可执行命令，
 * 在 Windows 上优先匹配 `.exe`/`.com`，其次匹配 npm 生成的 `.cmd`/`.bat` 包装脚本。
 */
function resolveCliExecutableInternal(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  options: { includeCodexRuntimeFallback?: boolean } = {}
): string | null {
  const trimmed = command.trim()
  if (!trimmed) return null
  const isWindows = process.platform === 'win32'
  const winExts = ['.exe', '.com', '.cmd', '.bat']
  const includeCodexRuntimeFallback = options.includeCodexRuntimeFallback !== false

  const probeCandidate = (basePath: string): string | null => {
    if (!isWindows) return isExecutableFile(basePath) ? basePath : null
    const ext = extname(basePath).toLowerCase()
    if (ext) return isExecutableFile(basePath) ? basePath : null
    for (const candidateExt of winExts) {
      const withExt = `${basePath}${candidateExt}`
      if (isExecutableFile(withExt)) return withExt
    }
    return isExecutableFile(basePath) ? basePath : null
  }

  if (isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    return probeCandidate(resolve(trimmed))
  }

  const rawEntries = (env.PATH || env.Path || '')
    .split(isWindows ? ';' : ':')
    .map(p => p.trim())
    .filter(Boolean)

  if (isWindows) {
    if (env.APPDATA) rawEntries.push(join(env.APPDATA, 'npm'))
    if (env.LOCALAPPDATA) {
      rawEntries.push(join(env.LOCALAPPDATA, 'pnpm'))
      rawEntries.push(join(env.LOCALAPPDATA, 'Programs'))
    }
    if (env.USERPROFILE) {
      rawEntries.push(
        join(env.USERPROFILE, '.local', 'bin'),
        join(env.USERPROFILE, '.bun', 'bin'),
        join(env.USERPROFILE, '.volta', 'bin'),
        join(env.USERPROFILE, 'scoop', 'shims')
      )
    }
    if (trimmed.toLowerCase() === 'codex' && includeCodexRuntimeFallback && env.USERPROFILE) {
      rawEntries.push(
        join(env.USERPROFILE, '.codex', '.sandbox-bin'),
        join(env.USERPROFILE, '.codex', 'plugins', '.plugin-appserver')
      )
    }
  } else {
    if (env.HOME) {
      rawEntries.push(
        join(env.HOME, '.local', 'bin'),
        join(env.HOME, '.npm-global', 'bin'),
        join(env.HOME, '.bun', 'bin'),
        join(env.HOME, '.volta', 'bin')
      )
    }
    rawEntries.push('/opt/homebrew/bin', '/usr/local/bin')
  }

  const seen = new Set<string>()
  for (const dir of rawEntries) {
    const key = isWindows ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    const hit = probeCandidate(join(dir, trimmed))
    if (hit) return hit
  }
  return null
}

export function resolveCliExecutable(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveCliExecutableInternal(command, env, { includeCodexRuntimeFallback: true })
}

const WINDOWS_APPX_CODEX_PATH_RE = /[\\/]WindowsApps[\\/]OpenAI\.Codex_[^\\/]+[\\/]app[\\/]resources[\\/]codex\.exe$/i

export function isStaleWindowsAppxCodexPath(command: string): boolean {
  return WINDOWS_APPX_CODEX_PATH_RE.test(command.trim())
}

async function probeWindowsAppxExecutable(
  packageName: 'OpenAI.Codex',
  relativeSegments: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): Promise<string | null> {
  if (process.platform !== 'win32' || env.PAPERFLOW_SKIP_APPX_PROBE === '1') {
    return null
  }
  return new Promise<string | null>(resolvePromise => {
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(value)
    }

    let child: ChildProcess
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-AppxPackage -Name '${packageName}').InstallLocation`],
        {
          env,
          shell: false,
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true
        }
      )
    } catch {
      finish(null)
      return
    }

    let stdout = ''
    const timer = setTimeout(() => {
      terminateProcessTree(child)
      finish(null)
    }, 8000)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.once('error', () => finish(null))
    child.once('close', () => {
      const locations = stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
      for (const dir of locations) {
        const candidate = join(dir, ...relativeSegments)
        if (isExecutableFile(candidate)) {
          finish(candidate)
          return
        }
      }
      finish(null)
    })
  })
}

async function probeCliVersion(
  executablePath: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | null> {
  if (env.PAPERFLOW_SKIP_VERSION_PROBE === '1') return null
  const isWindows = process.platform === 'win32'
  const ext = extname(executablePath).toLowerCase()
  const isWinBatch = isWindows && (ext === '.cmd' || ext === '.bat')

  return new Promise<string | null>(resolvePromise => {
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(value)
    }

    let child: ChildProcess
    try {
      if (isWinBatch) {
        const cmdLine = `"${quoteCmdToken(executablePath)} --version"`
        child = spawn(env.ComSpec || env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true
        })
      } else {
        child = spawn(executablePath, ['--version'], {
          env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        })
      }
    } catch {
      finish(null)
      return
    }

    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      terminateProcessTree(child)
      finish(null)
    }, 2500)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.once('error', () => finish(null))
    child.once('close', code => {
      if (code !== 0) {
        finish(null)
        return
      }
      const line = `${stdout}\n${stderr}`
        .split(/\r?\n/)
        .map(item => item.trim())
        .find(Boolean)
      finish(line ? line.slice(0, 80) : null)
    })
  })
}

async function detectGuiOnlyClient(
  _preset: 'gemini',
  env: NodeJS.ProcessEnv = process.env
): Promise<string | null> {
  if (process.platform === 'win32') {
    const geminiBase = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Google', 'Gemini') : null
    if (geminiBase && existsSync(geminiBase)) {
      try {
        const entries = readdirSync(geminiBase, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && entry.name.toLowerCase().startsWith('app-'))
          .sort((a, b) => b.name.localeCompare(a.name))
        for (const entry of entries) {
          const exePath = join(geminiBase, entry.name, 'Gemini.exe')
          if (isExecutableFile(exePath)) return exePath
        }
      } catch {
        // 忽略目录不可读
      }
    }
    return null
  }

  if (process.platform === 'darwin') {
    return existsSync('/Applications/Gemini.app') ? '/Applications/Gemini.app' : null
  }

  return null
}

/**
 * 扫描本机已安装的 AI 客户端（OpenAI Codex / Gemini CLI）及仅桌面端应用，
 * 供「翻译引擎设置」中一键识别并设为翻译引擎。
 */
export async function detectLocalAiClients(
  env: NodeJS.ProcessEnv = process.env,
  options: { probeVersion?: boolean } = {}
): Promise<DetectedLocalAiClient[]> {
  // 发现文件不等于授权运行，默认不执行 --version 探针。
  const probeVersion = options.probeVersion === true

  const detectCodex = async (): Promise<DetectedLocalAiClient> => {
    const pathHit = resolveCliExecutableInternal('codex', env, { includeCodexRuntimeFallback: false })
    if (pathHit) {
      return {
        preset: 'codex',
        name: 'OpenAI Codex',
        status: 'ready',
        command: pathHit,
        source: 'Codex CLI (PATH)',
        version: null,
        hint: '已就绪，可直接点击「设为翻译引擎」使用本机已登录的 Codex CLI。'
      }
    }
    const appxHit = await probeWindowsAppxExecutable('OpenAI.Codex', ['app', 'resources', 'codex.exe'], env)
    if (appxHit) {
      return {
        preset: 'codex',
        name: 'OpenAI Codex',
        status: 'ready',
        command: appxHit,
        source: 'OpenAI Codex 客户端',
        version: null,
        hint: '已从本机 OpenAI Codex 客户端发现内置 CLI，可直接一键设为翻译引擎。'
      }
    }
    const fallbackHit = resolveCliExecutableInternal('codex', env, { includeCodexRuntimeFallback: true })
    if (fallbackHit) {
      return {
        preset: 'codex',
        name: 'OpenAI Codex',
        status: 'ready',
        command: fallbackHit,
        source: 'Codex 本地运行时',
        version: null,
        hint: '已检测到本机 Codex 运行时 CLI，可直接一键设为翻译引擎。'
      }
    }
    return {
      preset: 'codex',
      name: 'OpenAI Codex',
      status: 'not-found',
      command: null,
      source: null,
      version: null,
      hint: '未检测到 Codex 客户端或 codex CLI，可点击「手动指定…」选择本地可执行程序。'
    }
  }

  const detectGemini = async (): Promise<DetectedLocalAiClient> => {
    const cliHit = resolveCliExecutableInternal('gemini', env, { includeCodexRuntimeFallback: false })
    if (cliHit) {
      return {
        preset: 'gemini',
        name: 'Gemini CLI',
        status: 'ready',
        command: cliHit,
        source: 'Gemini CLI',
        version: null,
        hint: '已就绪，可直接点击「设为翻译引擎」使用本机 Gemini CLI。'
      }
    }
    const guiHit = await detectGuiOnlyClient('gemini', env)
    if (guiHit) {
      return {
        preset: 'gemini',
        name: 'Gemini CLI',
        status: 'gui-only',
        command: null,
        source: 'Gemini 桌面应用（仅桌面端）',
        version: null,
        hint: '检测到本机 Gemini 桌面窗口应用（无 CLI 接口），如需接入请安装 Gemini CLI（gemini）或点击「手动指定…」。'
      }
    }
    return {
      preset: 'gemini',
      name: 'Gemini CLI',
      status: 'not-found',
      command: null,
      source: null,
      version: null,
      hint: '未检测到 Gemini CLI，安装 gemini 后点击「重新扫描」或「手动指定…」。'
    }
  }

  const detected = await Promise.all([detectCodex(), detectGemini()])
  if (probeVersion) {
    await Promise.all(
      detected.map(async entry => {
        if (entry.status === 'ready' && entry.command) {
          entry.version = await probeCliVersion(entry.command, env)
        }
      })
    )
  }
  return detected
}

export async function resolveConfiguredCli(
  { preset, command }: Pick<CliConfiguration, 'preset' | 'command'>,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  const trimmed = command.trim()
  if (!trimmed) return null
  const probeWindowsCodex = async (): Promise<string | null> => {
    const standard = resolveCliExecutableInternal('codex', env, { includeCodexRuntimeFallback: false })
    if (standard) return standard
    const appx = await probeWindowsAppxExecutable('OpenAI.Codex', ['app', 'resources', 'codex.exe'], env)
    if (appx) return appx
    return resolveCliExecutableInternal('codex', env, { includeCodexRuntimeFallback: true })
  }
  if (trimmed.toLowerCase() === 'codex' && process.platform === 'win32') {
    return probeWindowsCodex()
  }
  const direct = resolveCliExecutable(trimmed, env)
  if (direct) return direct
  // Microsoft Store 更新 OpenAI.Codex 后会替换版本号目录，自动重新探测当前有效版本（仍需主进程授权校验哈希）。
  if (preset === 'codex' && process.platform === 'win32' && isStaleWindowsAppxCodexPath(trimmed)) {
    return probeWindowsCodex()
  }
  return null
}
