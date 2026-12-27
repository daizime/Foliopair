import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { LibraryDatabase } from './database'

export const LIBRARY_DATABASE_FILENAME = 'foliopair.sqlite'
const LEGACY_DATABASE_FILENAME = 'paperflow.sqlite'
const DIRECTORY_POINTER = 'data-dir.txt'
const MOVE_JOURNAL = 'data-move.json'
const MOVE_MARKER = '.foliopair-move'
const DATA_ENTRIES = [
  LIBRARY_DATABASE_FILENAME, `${LIBRARY_DATABASE_FILENAME}-wal`, `${LIBRARY_DATABASE_FILENAME}-journal`,
  LEGACY_DATABASE_FILENAME, `${LEGACY_DATABASE_FILENAME}-wal`, `${LEGACY_DATABASE_FILENAME}-journal`,
  'library', 'Preferences', 'Secure Preferences', 'Local State', 'Local Storage',
  'Session Storage', 'IndexedDB', 'WebStorage', 'Network'
] as const

interface FileReceipt { path: string; sha256: string; managedPdf?: boolean }
interface MoveRequest {
  id: string
  source: string
  destination: string
  files?: FileReceipt[]
}

function pathKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

function overlaps(first: string, second: string): boolean {
  const a = pathKey(first)
  const b = pathKey(second)
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep) || b.startsWith(a.endsWith(sep) ? a : a + sep)
}

function sha256(path: string): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  const chunk = Buffer.allocUnsafe(1024 * 1024)
  try {
    let length = readSync(fd, chunk)
    while (length > 0) {
      hash.update(chunk.subarray(0, length))
      length = readSync(fd, chunk)
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}

function inventory(root: string): { directories: string[]; files: FileReceipt[] } {
  const directories: string[] = []
  const files: FileReceipt[] = []
  const visit = (path: string): void => {
    const entry = lstatSync(path)
    const name = relative(root, path)
    if (entry.isDirectory()) {
      directories.push(name)
      for (const child of readdirSync(path)) visit(join(path, child))
    } else if (entry.isFile()) {
      files.push({ path: name, sha256: sha256(path) })
    } else {
      throw new Error(`数据目录包含链接或特殊文件：${name}。`)
    }
  }
  for (const name of DATA_ENTRIES) {
    const path = join(root, name)
    if (lstatSync(path, { throwIfNoEntry: false })) visit(path)
  }
  return { directories, files }
}

function writeAtomically(path: string, contents: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600, flush: true })
  try {
    renameSync(temporary, path)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

function getPointer(path: string): string | undefined {
  if (!existsSync(path)) return undefined
  const buffer = readFileSync(path)
  // NSIS 使用带 BOM 的 UTF-16LE，保留包含中文的安装目录选择。
  const value = buffer[0] === 0xff && buffer[1] === 0xfe
    ? buffer.subarray(2).toString('utf16le')
    : buffer.toString('utf8')
  if (!isAbsolute(value) || /[\0\r\n]/.test(value)) throw new Error('数据目录配置无效。')
  return value
}

function isDirectoryNotEmpty(path: string): boolean {
  return existsSync(path) && readdirSync(path).length > 0
}

function discardStage(stage: string, id: string): void {
  if (lstatSync(stage, { throwIfNoEntry: false })?.isDirectory() && realpathSync(stage) === stage &&
      readFileSync(join(stage, MOVE_MARKER), 'utf8') === id) {
    rmSync(stage, { recursive: true })
  }
}

export function libraryDatabasePath(directory: string): string {
  const next = join(directory, LIBRARY_DATABASE_FILENAME)
  const legacy = join(directory, LEGACY_DATABASE_FILENAME)
  const hasLegacy = existsSync(legacy)
  if (hasLegacy && existsSync(next)) {
    throw new Error('同一数据目录同时存在 paperflow.sqlite 和 foliopair.sqlite。请先完整备份该目录并确认使用哪份数据库，文献未清理。')
  }
  const path = hasLegacy ? legacy : next
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry && (!entry.isFile() || (entry.size === 0 && isDirectoryNotEmpty(join(directory, 'library'))))) {
    throw new Error('文献数据库为空或不可用，已停止加载以保留文献。请检查数据目录和备份。')
  }
  return path
}

function validateCopy(directory: string, options?: { foldWal?: boolean; snapshot?: FileReceipt[] }): Set<string> {
  const db = new LibraryDatabase(libraryDatabasePath(directory), { fileMustExist: true })
  try {
    db.verifyIntegrity()
    const library = join(directory, 'library')
    const documents = db.listStoredDocuments(true)
    if (options?.snapshot) {
      // 新库可能已写入阅读进度，按文献文件核验，不能直接比较 SQLite 文件哈希。
      const copied = new Map(documents.map(doc => [join('library', doc.storedFilename), doc.sha256]))
      for (const file of options.snapshot) {
        if (dirname(file.path) !== 'library' || !/\.pdf$/i.test(file.path)) continue
        // 用户手动放入的 PDF 不一定有索引，按文件核对，入库文件还必须能在新库中找到。
        if (file.managedPdf === false) {
          const path = join(directory, file.path)
          if (!lstatSync(path).isFile() || sha256(path) !== file.sha256) throw new Error('附加文件校验失败。')
        } else if (copied.get(file.path) !== file.sha256) {
          throw new Error('新库缺少原文献记录。')
        }
      }
    }
    for (const doc of documents) {
      const file = join(library, doc.storedFilename)
      if (doc.storedFilename !== `${doc.id}.pdf` || !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
          sha256(file) !== doc.sha256) {
        throw new Error(`迁移校验失败：无法读取完整的「${doc.displayTitle}」。`)
      }
    }
    if (options?.foldWal) {
      db.foldWalForRename()
    }
    return new Set(documents.map(doc => join('library', doc.storedFilename)))
  } finally {
    db.close()
  }
}

export class DataDirectory {
  private readonly pointer: string
  private readonly journal: string
  private activeMove: MoveRequest | undefined

  constructor(
    private readonly controlDirectory: string,
    private readonly defaultDirectory: string,
    private readonly legacyDirectory: string,
    private readonly installationDirectory: string
  ) {
    this.pointer = join(controlDirectory, DIRECTORY_POINTER)
    this.journal = join(controlDirectory, MOVE_JOURNAL)
  }

  resolveDirectory(): string {
    const saved = getPointer(this.pointer)
    if (saved) return this.validateLocation(saved)
    if (existsSync(libraryDatabasePath(this.legacyDirectory))) return this.validateLocation(this.legacyDirectory)
    mkdirSync(this.defaultDirectory, { recursive: true, mode: 0o700 })
    return this.validateLocation(this.defaultDirectory)
  }

  private validateLocation(path: string, allowMissing = false): string {
    if (!isAbsolute(path) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path))) {
      throw new Error('请选择本机磁盘上的数据目录。')
    }
    const location = resolve(path)
    const entry = lstatSync(location, { throwIfNoEntry: false })
    if ((!entry && !allowMissing) || (entry && !entry.isDirectory())) {
      throw new Error('数据目录不可访问，或所选位置是目录链接。')
    }
    const canonical = entry ? realpathSync(location) : join(realpathSync(dirname(location)), parse(location).base)
    if (canonical === parse(canonical).root || overlaps(canonical, this.controlDirectory) ||
        overlaps(canonical, this.installationDirectory)) {
      throw new Error('数据目录必须与程序安装位置分开，并且不能使用磁盘根目录。')
    }
    return canonical
  }

  requestMove(source: string, destination: string): void {
    const selected = this.validateLocation(destination)
    if (overlaps(source, selected)) throw new Error('请选择与当前数据目录分开的空文件夹。')
    if (isDirectoryNotEmpty(selected)) throw new Error('请选择空文件夹，避免与已有文件混合。')
    if (existsSync(this.journal)) throw new Error('已有数据迁移尚未完成。')
    writeAtomically(this.journal, JSON.stringify({ id: randomUUID(), source, destination: selected } satisfies MoveRequest))
  }

  /** 在旧进程退出、SQLite 和 Chromium 配置均关闭后运行。 */
  prepareStartup(): { directory: string; notice?: string } {
    const current = this.resolveDirectory()
    if (!existsSync(this.journal)) return { directory: current }
    const request = JSON.parse(readFileSync(this.journal, 'utf8')) as MoveRequest
    if (!/^[a-f0-9-]{36}$/.test(request.id) ||
        ![request.source, request.destination].some(path => pathKey(path) === pathKey(current))) {
      throw new Error('数据迁移记录与当前目录不一致。')
    }
    const stage = join(dirname(request.destination), `.foliopair-${request.id}.moving`)
    const destination = this.validateLocation(request.destination, true)
    if (destination !== request.destination || overlaps(request.source, destination)) {
      throw new Error('数据迁移目录已变化。')
    }
    if (pathKey(current) === pathKey(destination)) {
      if (!request.files || !existsSync(join(destination, LIBRARY_DATABASE_FILENAME))) {
        throw new Error('迁移后的数据目录不可用。')
      }
      try {
        validateCopy(destination)
        this.activeMove = request
        return { directory: destination }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        return { directory: destination, notice: `新文献库未通过复核，已保留原目录 ${request.source}。${detail}` }
      }
    }
    try {
      const source = this.validateLocation(request.source)
      if (source !== request.source || overlaps(source, destination)) throw new Error('原数据目录已变化。')
      if (!request.files) {
        if (existsSync(stage)) discardStage(stage, request.id)
        if (isDirectoryNotEmpty(destination)) throw new Error('目标文件夹已有文件。')
        mkdirSync(stage, { mode: 0o700 })
        writeFileSync(join(stage, MOVE_MARKER), request.id, { flag: 'wx', flush: true })
        const snapshot = inventory(source)
        for (const path of snapshot.directories) mkdirSync(join(stage, path), { mode: 0o700 })
        for (const entry of snapshot.files) {
          const copied = join(stage, entry.path)
          copyFileSync(join(source, entry.path), copied, constants.COPYFILE_EXCL)
          const fd = openSync(copied, 'r+')
          try { fsyncSync(fd) } finally { closeSync(fd) }
          if (sha256(copied) !== entry.sha256) throw new Error(`复制校验失败：${entry.path}。`)
        }
        const stagedDatabase = libraryDatabasePath(stage)
        const isLegacyStage = stagedDatabase === join(stage, LEGACY_DATABASE_FILENAME)
        const managedFiles = validateCopy(stage, { foldWal: isLegacyStage })
        for (const file of snapshot.files) {
          if (dirname(file.path) === 'library' && /\.pdf$/i.test(file.path)) file.managedPdf = managedFiles.has(file.path)
        }
        if (isLegacyStage) {
          if (existsSync(`${stagedDatabase}-wal`) || existsSync(`${stagedDatabase}-journal`)) {
            throw new Error('文献数据库尚有待提交的数据。')
          }
          renameSync(stagedDatabase, join(stage, LIBRARY_DATABASE_FILENAME))
        }
        request.files = snapshot.files
        writeAtomically(this.journal, JSON.stringify(request))
      } else {
        this.verifySource(request, false)
      }
      const copiedDirectory = existsSync(stage) ? stage : destination
      if (!lstatSync(copiedDirectory).isDirectory() || readFileSync(join(copiedDirectory, MOVE_MARKER), 'utf8') !== request.id) {
        throw new Error('迁移副本与本次操作不一致。')
      }
      if (copiedDirectory === stage) {
        if (existsSync(destination)) rmdirSync(destination)
        renameSync(stage, destination)
      }
      validateCopy(destination)
      writeAtomically(this.pointer, destination)
      this.activeMove = request
      return { directory: destination }
    } catch (error) {
      unlinkSync(this.journal)
      try { discardStage(stage, request.id) } catch { /* 无法访问的临时副本保留给用户。 */ }
      const detail = error instanceof Error ? error.message : String(error)
      const copy = existsSync(stage) ? ` 临时副本位于 ${stage}。` : ''
      return { directory: current, notice: `数据迁移未完成，已继续使用原目录。${detail}${copy}` }
    }
  }

  private verifySource(request: MoveRequest, allowRemovedFiles: boolean): ReturnType<typeof inventory> {
    const actual = inventory(request.source)
    const expected = new Map(request.files?.map(file => [file.path, file.sha256]))
    if ((!allowRemovedFiles && actual.files.length !== expected.size) ||
        actual.files.some(file => expected.get(file.path) !== file.sha256)) {
      throw new Error('迁移期间原目录的文件发生了变化。')
    }
    return actual
  }

  /** 只有新文献库已由工作区成功读取时，才清理仍与迁移快照相同的旧文件。 */
  finishMove(): string | undefined {
    const request = this.activeMove
    if (!request) return undefined
    this.activeMove = undefined
    try {
      if (this.validateLocation(request.destination) !== request.destination ||
          overlaps(request.source, request.destination) ||
          readFileSync(join(request.destination, MOVE_MARKER), 'utf8') !== request.id) {
        throw new Error('数据目录已变化。')
      }
      if (lstatSync(request.source, { throwIfNoEntry: false })) {
        if (this.validateLocation(request.source) !== request.source) throw new Error('原数据目录已变化。')
        const snapshot = this.verifySource(request, true)
        validateCopy(request.destination, { snapshot: request.files })
        for (const file of snapshot.files) unlinkSync(join(request.source, file.path))
        for (const path of snapshot.directories.reverse()) rmdirSync(join(request.source, path))
        if (readdirSync(request.source).length === 0) rmdirSync(request.source)
      }
      unlinkSync(this.journal)
      unlinkSync(join(request.destination, MOVE_MARKER))
      return '已迁移文献库并清理原目录中的文献和设置。'
    } catch {
      return `文献库已迁移。原目录还有待清理的文件：${request.source}。`
    }
  }
}
