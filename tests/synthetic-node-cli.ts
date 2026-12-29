import { writeFile } from 'node:fs/promises'

/** POSIX 直接授权和执行合成桩，避免每次授权都重复读取整个 Node 解释器。Windows 使用原生可执行程序。 */
export async function writeSyntheticNodeCli(path: string, source: string) {
  const program = [
    '#!/usr/bin/env node',
    'if (process.argv[2] !== "--stdio") throw new Error("missing synthetic CLI argument")',
    source
  ].join('\n')
  await writeFile(path, program, { mode: 0o700 })
  return process.platform === 'win32'
    ? { command: process.execPath, extraArgs: [path, '--stdio'] }
    : { command: path, extraArgs: ['--stdio'] }
}
