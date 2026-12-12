import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { createGzip } from 'node:zlib'
import { Header } from 'tar'

export interface PackageEntry {
  path: string
  contents: Buffer
  mode: number
  directory?: boolean
}

// 直接使用归档中的 POSIX 权限，避免经过 Windows 文件系统丢失可执行位。
function* tarBlocks(files: readonly PackageEntry[]): Generator<Buffer> {
  const seen = new Set<string>()
  for (const { path, contents, mode, directory } of files) {
    const name = path.replace(/\/$/, '')
    if (seen.has(name) || /[\\:]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..') ||
        (mode !== 0o755 && mode !== 0o644) || (directory && contents.length)) {
      throw new Error(`不支持的 Debian 归档成员：${path}`)
    }
    seen.add(name)
    const header = new Header({
      path: './' + path, mode, size: contents.length, mtime: new Date(0),
      type: directory ? 'Directory' : 'File', uid: 0, gid: 0, uname: 'root', gname: 'root'
    })
    const block = Buffer.alloc(512)
    if (header.encode(block)) throw new Error(`路径超出 ustar 限制：${path}`)
    yield block
    if (contents.length) yield contents
    if (contents.length % 512) yield Buffer.alloc(512 - contents.length % 512)
  }
  yield Buffer.alloc(1024)
}

async function compress(files: readonly PackageEntry[]): Promise<Buffer> {
  const gzip = createGzip()
  const source = Readable.from(tarBlocks(files))
  source.on('error', error => gzip.destroy(error))
  const chunks: Buffer[] = []
  for await (const chunk of source.pipe(gzip)) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/** deb(5) 固定三个短名 ar 成员，奇数长度在成员外补一个换行。 */
export async function writePortableDeb(output: string, control: PackageEntry[], data: PackageEntry[]): Promise<void> {
  function* members(metadata: Buffer, payload: Buffer): Generator<Buffer> {
    yield Buffer.from('!<arch>\n')
    for (const [name, bytes] of [['debian-binary', Buffer.from('2.0\n')], ['control.tar.gz', metadata], ['data.tar.gz', payload]] as const) {
      const head = name.padEnd(16) + '0'.padEnd(12) + '0'.padEnd(6) + '0'.padEnd(6) +
        '100644'.padEnd(8) + String(bytes.length).padEnd(10) + '`\n'
      if (head.length !== 60) throw new Error('Debian 成员大小超出 ar 限制')
      yield Buffer.from(head, 'ascii')
      yield bytes
      if (bytes.length % 2) yield Buffer.from('\n')
    }
  }
  // dpkg 按归档顺序解包。不能假定目标机器已存在 /opt 或图标层级。
  const directories = new Map<string, PackageEntry>()
  for (const entry of data) {
    const parts = entry.path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const path = parts.slice(0, i).join('/') + '/'
      directories.set(path, { path, contents: Buffer.alloc(0), mode: 0o755, directory: true })
    }
    if (entry.directory) directories.set(entry.path.replace(/\/?$/, '/'), entry)
  }
  const archive = members(await compress(control), await compress([...directories.values(), ...data.filter(file => !file.directory)]))
  await mkdir(dirname(output), { recursive: true })
  const temporary = output + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, archive, { flag: 'wx', flush: true })
    await rename(temporary, output)
  } finally {
    await rm(temporary, { force: true })
  }
}
