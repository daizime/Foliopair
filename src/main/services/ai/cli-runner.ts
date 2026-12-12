import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import {
  cliArgumentTemplate,
  type CliConfiguration,
  type TranslationCliAuthorization
} from '../translation-cli-authorization'
import { resolveConfiguredCli } from './cli-discovery'
import { quoteCmdToken, terminateProcessTree } from './cli-process'

/**
 * 从 CLI 退出后的 stderr/stdout 提取真正可读的错误尾部，避免 Codex 启动头部横幅占满前 240 字符。
 */
export function extractCliErrorDetail(stderr: string, stdout: string): string {
  const raw = (stderr || stdout).trim()
  if (!raw) return ''

  let body = raw
  const bannerMatches = [...raw.matchAll(/^-{6,}\s*$/gm)]
  if (bannerMatches.length >= 2) {
    const secondEnd = (bannerMatches[1].index ?? 0) + bannerMatches[1][0].length
    const afterBanner = raw.slice(secondEnd).trim()
    if (afterBanner) body = afterBanner
  }

  if (body.length <= 280) return body

  const lines = body
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const errorLines = lines.filter(line =>
    /\b(error|failed|fatal|unauthorized|forbidden|timeout|timed out|invalid|not found|unsupported|exceeded|denied|refused)\b/i.test(
      line
    )
  )
  if (errorLines.length > 0) {
    return errorLines.slice(-3).join(' | ').slice(-280)
  }
  return body.slice(-280)
}

/** 发现的路径须经主进程重新核验授权，进程只能运行已核验的程序。 */
export async function invokeCli(
  cli: CliConfiguration,
  prompt: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
  authorization: TranslationCliAuthorization
): Promise<{ output: string; resolvedCommand: string }> {
  const located = await resolveConfiguredCli(cli, env)
  if (!located) {
    throw new Error(`未在系统路径或本机客户端目录中找到 CLI 命令「${cli.command}」，请检查是否已安装或点击「浏览程序…」选择可执行文件。`)
  }
  const resolved = await authorization.requireApproved(cli, located)
  if (signal.aborted) throw new Error('翻译任务已取消。')

  const workDir = mkdtempSync(join(tmpdir(), 'foliopair-cli-'))
  const codexOutFile = join(workDir, 'codex-last.txt')
  const timeoutMs = cli.timeoutSec * 1000
  const { preset } = cli
  const args = cliArgumentTemplate(cli, codexOutFile)

  const isWindows = process.platform === 'win32'
  const ext = extname(resolved).toLowerCase()
  const isWinBatch = isWindows && (ext === '.cmd' || ext === '.bat')

  try {
    const result = await new Promise<string>((resolvePromise, rejectPromise) => {
      if (signal.aborted) {
        rejectPromise(new Error('翻译任务已取消。'))
        return
      }

      let child: ChildProcess
      try {
        if (isWinBatch) {
          const cmdLine = `"${[quoteCmdToken(resolved), ...args.map(quoteCmdToken)].join(' ')}"`
          child = spawn(env.ComSpec || env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
            cwd: workDir,
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            windowsVerbatimArguments: true
          })
        } else {
          child = spawn(resolved, args, {
            cwd: workDir,
            env,
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
          })
        }
      } catch (spawnError: unknown) {
        rejectPromise(new Error(`启动 CLI 失败：${spawnError instanceof Error ? spawnError.message : String(spawnError)}`))
        return
      }

      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false

      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        fn()
      }

      const onAbort = (): void => {
        terminateProcessTree(child)
        finish(() => rejectPromise(new Error('翻译任务已取消。')))
      }

      signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        timedOut = true
        terminateProcessTree(child)
        finish(() => rejectPromise(new Error(`CLI 翻译超时（超过 ${cli.timeoutSec} 秒）。`)))
      }, timeoutMs)

      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => { stdout += chunk })
      child.stderr?.on('data', (chunk: string) => { stderr += chunk })

      child.once('error', error => {
        finish(() => rejectPromise(new Error(`CLI 执行出错：${error.message}`)))
      })

      child.once('close', code => {
        finish(() => {
          if (signal.aborted) {
            rejectPromise(new Error('翻译任务已取消。'))
            return
          }
          if (timedOut) {
            rejectPromise(new Error(`CLI 翻译超时（超过 ${cli.timeoutSec} 秒）。`))
            return
          }
          if (code !== 0) {
            const detail = extractCliErrorDetail(stderr, stdout)
            rejectPromise(new Error(`CLI 退出码 ${code ?? 'null'}${detail ? `：${detail}` : ''}`))
            return
          }
          let finalOutput = stdout.trim()
          if (preset === 'codex' && existsSync(codexOutFile)) {
            const msg = readFileSync(codexOutFile, 'utf8').trim()
            if (msg) finalOutput = msg
          }
          if (!finalOutput) {
            rejectPromise(new Error('CLI 已完成但未返回任何译文内容。'))
            return
          }
          resolvePromise(finalOutput)
        })
      })

      // 子进程未读完 stdin 即退出时，写入失败只以异步 error 事件上报。
      child.stdin?.on('error', () => {})
      try {
        child.stdin?.write(prompt, 'utf8')
        child.stdin?.end()
      } catch {
        // 进程提前退出时由 error/close 处理
      }
    })

    return { output: result, resolvedCommand: resolved }
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      // 清理临时目录失败不掩盖主流程结果
    }
  }
}
