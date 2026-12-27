import { constants, lstatSync, readdirSync, unlinkSync, type Dirent } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  formatPdfByteSize,
  hasControlCharacters,
  MAX_PDF_BYTES as SHARED_MAX_PDF_BYTES,
  type DocumentRecord,
  type ImportResult,
  type ResetLibraryResult
} from '../../shared/contracts'
import { documentIdSchema, pageNumberSchema } from '../../shared/schemas'
import { LibraryDatabase, type StoredDocumentRecord } from './database'

export const MAX_PDF_BYTES = SHARED_MAX_PDF_BYTES
const ORPHAN_PDF_PATTERN = /^[a-f0-9-]{36}\.pdf$/
const ORPHAN_TMP_PATTERN = /^\.[a-f0-9-]{36}\.tmp$/
const WEB_FETCH_PART_PATTERN = /^\.webfetch-[a-f0-9-]{36}\.part$/
const STREAM_COPY_CHUNK_BYTES = 256 * 1024

export class PdfStreamHeaderError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PdfStreamHeaderError'
  }
}

export interface StreamImportInput {
  originalFilename: string
  stream: ReadableStream<Uint8Array>
  expectedContentLength?: number
  temporary?: boolean
  sourceUrl?: string | null
  title?: string
  tags?: string[]
  folderId?: string | null
}

export interface LocalFileStreamingImportInput {
  sourcePath: string
  originalFilename: string
  temporary?: boolean
  sourceUrl?: string | null
  title?: string
  tags?: string[]
  folderId?: string | null
  deleteSource?: boolean
}

export interface PromoteTemporaryDocumentOptions {
  displayTitle?: string
  tags?: string[]
  folderId?: string | null
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && String(error.code) === code
}

function labelPrefix(filename?: string): string {
  return filename ? `「${filename}」` : ''
}

function toPublicDocumentRecord(record: StoredDocumentRecord): DocumentRecord {
  return {
    id: record.id,
    originalFilename: record.originalFilename,
    displayTitle: record.displayTitle,
    byteSize: record.byteSize,
    pageCount: record.pageCount,
    importedAt: record.importedAt,
    starred: record.starred,
    tags: record.tags,
    folderId: record.folderId,
    readingStatus: record.readingStatus,
    ...(record.isTemporary ? { isTemporary: true } : {}),
    ...(record.sourceUrl ? { sourceUrl: record.sourceUrl } : {})
  }
}

function validateDroppedFilename(rawFilename: string): string {
  const trimmed = rawFilename.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\\') || hasControlCharacters(trimmed)) {
    throw new Error('文件名无效：仅支持单个本地 PDF 文件，不能包含路径分隔符或控制字符。')
  }
  const name = basename(trimmed)
  if (!name || name !== trimmed || name === '.' || name === '..') {
    throw new Error('文件名无效：仅支持单个本地 PDF 文件。')
  }
  if (extname(name).toLowerCase() !== '.pdf') {
    throw new Error(`「${name}」导入失败：请选择扩展名为 .pdf 的文件。`)
  }
  return name
}

function dedupeTags(tags?: readonly string[]): string[] {
  if (!tags || tags.length === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of tags) {
    const clean = raw.trim()
    const key = clean.toLowerCase()
    if (!clean || seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

export function validatePdfHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && /^%PDF-[12]\.[0-9]$/.test(Buffer.from(bytes.subarray(0, 8)).toString('latin1'))
}

export function validatePdfSize(byteSize: number): boolean {
  return Number.isSafeInteger(byteSize) && byteSize > 0 && byteSize <= MAX_PDF_BYTES
}

function friendlyFileError(error: unknown, filename?: string): Error {
  if (error instanceof PdfStreamHeaderError) return error
  const prefix = labelPrefix(filename)
  if (error instanceof Error && 'code' in error) {
    const code = String(error.code)
    if (['EACCES', 'EPERM', 'EBUSY', 'ETXTBSY'].includes(code)) {
      return new Error(`${prefix}无法访问 PDF：文件可能被占用，或没有读取权限。请关闭占用程序后重试。`)
    }
    if (code === 'ENOENT') {
      return new Error(`${prefix}PDF 文件不存在或已被移动，请重新选择文件。`)
    }
    if (code === 'ENOSPC' || code === 'SQLITE_FULL') {
      return new Error(`${prefix}磁盘空间不足，无法保存文献。请释放空间后重试。`)
    }
    if (code === 'EIO') {
      return new Error(`${prefix}读取或保存 PDF 时发生磁盘错误，请检查磁盘后重试。`)
    }
    if (code === 'EEXIST' || code === 'ENOTDIR') {
      return new Error(`${prefix}文献库存储目录不可用，请检查本地文献库后重试。`)
    }
    if (code === 'EISDIR') {
      return new Error(`${prefix}所选项目不是普通 PDF 文件。`)
    }
  }
  return error instanceof Error ? error : new Error(`${prefix}PDF 导入失败，请重新选择文件。`)
}

/** 文件读取、哈希与落盘使用同一有界快照，同时支持网络流边写入临时文件边校验 SHA-256。 */
export class DocumentService {
  private importQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly database: LibraryDatabase,
    private readonly libraryDir: string,
    private readonly validatePdf: (bytes: Uint8Array) => Promise<number>,
    private readonly tempLibraryDir: string = join(dirname(libraryDir), 'temp-library')
  ) {}

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.importQueue.then(task)
    this.importQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  private directoryForDocument(isTemporary: boolean): string {
    return isTemporary ? this.tempLibraryDir : this.libraryDir
  }

  importFile(sourcePath: string): Promise<ImportResult> {
    return this.enqueue(() => this.importSnapshot(sourcePath))
  }

  importBuffer(originalFilename: string, bytes: Uint8Array): Promise<ImportResult> {
    return this.enqueue(() => this.importBytesSnapshot(originalFilename, bytes))
  }

  async importStream(input: StreamImportInput): Promise<ImportResult> {
    const safeName = validateDroppedFilename(input.originalFilename)
    const temporary = Boolean(input.temporary)
    if (
      input.expectedContentLength !== undefined &&
      Number.isFinite(input.expectedContentLength) &&
      input.expectedContentLength > MAX_PDF_BYTES
    ) {
      await input.stream.cancel().catch(() => {})
      throw new Error(`「${safeName}」超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(input.expectedContentLength)}）。`)
    }

    const targetDir = this.directoryForDocument(temporary)
    await mkdir(targetDir, { recursive: true })
    const stagingPath = join(targetDir, `.${randomUUID()}.tmp`)
    const reader = input.stream.getReader()
    const hash = createHash('sha256')
    const headerBuf = Buffer.alloc(8)
    let headerBytes = 0
    let headerChecked = false
    let totalBytes = 0
    let handle: Awaited<ReturnType<typeof open>> | null = null

    try {
      handle = await open(stagingPath, 'wx', 0o600)
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue

        totalBytes += value.byteLength
        if (totalBytes > MAX_PDF_BYTES) {
          await reader.cancel().catch(() => {})
          throw new Error(`「${safeName}」超出限制：单个 PDF 不能超过 100 MiB。`)
        }

        if (headerBytes < 8) {
          const take = Math.min(8 - headerBytes, value.byteLength)
          Buffer.from(value.subarray(0, take)).copy(headerBuf, headerBytes)
          headerBytes += take
          if (headerBytes === 8 && !headerChecked) {
            headerChecked = true
            if (!validatePdfHeader(headerBuf)) {
              await reader.cancel().catch(() => {})
              throw new PdfStreamHeaderError(`「${safeName}」导入失败：文件内容不是有效 PDF，缺少合法 PDF 文件头。`)
            }
          }
        }

        hash.update(value)
        let offset = 0
        while (offset < value.byteLength) {
          const written = await handle.write(value, offset, value.byteLength - offset)
          if (written.bytesWritten <= 0) {
            throw new Error(`「${safeName}」写入临时文件失败。`)
          }
          offset += written.bytesWritten
        }
      }

      if (totalBytes === 0) {
        throw new PdfStreamHeaderError(`「${safeName}」导入失败：PDF 文件为空（0 B）。`)
      }
      if (headerBytes < 8 || !validatePdfHeader(headerBuf.subarray(0, headerBytes))) {
        throw new PdfStreamHeaderError(`「${safeName}」导入失败：文件内容不是有效 PDF，缺少合法 PDF 文件头。`)
      }

      await handle.sync()
      await handle.close()
      handle = null

      const sha256 = hash.digest('hex')
      return await this.enqueue(() =>
        this.commitStagedFile({
          stagingPath,
          originalFilename: safeName,
          sha256,
          byteSize: totalBytes,
          temporary,
          sourceUrl: input.sourceUrl ?? null,
          title: input.title,
          tags: input.tags,
          folderId: input.folderId
        })
      )
    } catch (error: unknown) {
      if (handle) {
        await handle.close().catch(() => {})
        handle = null
      }
      await unlink(stagingPath).catch(() => {})
      throw friendlyFileError(error, safeName)
    }
  }

  async importLocalFileStreaming(input: LocalFileStreamingImportInput): Promise<ImportResult> {
    const safeName = validateDroppedFilename(input.originalFilename)
    const temporary = Boolean(input.temporary)
    const targetDir = this.directoryForDocument(temporary)
    await mkdir(targetDir, { recursive: true })
    const stagingPath = join(targetDir, `.${randomUUID()}.tmp`)

    let srcHandle: Awaited<ReturnType<typeof open>> | null = null
    let dstHandle: Awaited<ReturnType<typeof open>> | null = null
    try {
      srcHandle = await open(input.sourcePath, constants.O_RDONLY)
      const st = await srcHandle.stat()
      if (!st.isFile()) {
        throw new Error(`「${safeName}」不是普通 PDF 文件。`)
      }
      if (!validatePdfSize(st.size)) {
        throw new Error(
          st.size === 0
            ? `「${safeName}」导入失败：PDF 文件为空（0 B）。`
            : `「${safeName}」超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(st.size)}）。`
        )
      }

      dstHandle = await open(stagingPath, 'wx', 0o600)
      const hash = createHash('sha256')
      const buf = Buffer.allocUnsafe(STREAM_COPY_CHUNK_BYTES)
      const headerBuf = Buffer.alloc(8)
      let headerBytes = 0
      let headerChecked = false
      let totalBytes = 0

      while (true) {
        const readRes = await srcHandle.read(buf, 0, buf.length, null)
        if (readRes.bytesRead === 0) break
        const slice = buf.subarray(0, readRes.bytesRead)
        totalBytes += slice.length
        if (totalBytes > MAX_PDF_BYTES) {
          throw new Error(`「${safeName}」超出限制：单个 PDF 不能超过 100 MiB。`)
        }
        if (headerBytes < 8) {
          const take = Math.min(8 - headerBytes, slice.length)
          slice.copy(headerBuf, headerBytes, 0, take)
          headerBytes += take
          if (headerBytes === 8 && !headerChecked) {
            headerChecked = true
            if (!validatePdfHeader(headerBuf)) {
              throw new PdfStreamHeaderError(`「${safeName}」导入失败：文件内容不是有效 PDF，缺少合法 PDF 文件头。`)
            }
          }
        }
        hash.update(slice)
        let offset = 0
        while (offset < slice.length) {
          const written = await dstHandle.write(slice, offset, slice.length - offset)
          if (written.bytesWritten <= 0) throw new Error(`「${safeName}」写入临时文件失败。`)
          offset += written.bytesWritten
        }
      }

      if (totalBytes === 0 || headerBytes < 8 || !validatePdfHeader(headerBuf)) {
        throw new PdfStreamHeaderError(`「${safeName}」导入失败：文件内容不是有效 PDF，缺少合法 PDF 文件头。`)
      }

      await dstHandle.sync()
      await dstHandle.close()
      dstHandle = null
      await srcHandle.close()
      srcHandle = null

      const sha256 = hash.digest('hex')
      return await this.enqueue(() =>
        this.commitStagedFile({
          stagingPath,
          originalFilename: safeName,
          sha256,
          byteSize: totalBytes,
          temporary,
          sourceUrl: input.sourceUrl ?? null,
          title: input.title,
          tags: input.tags,
          folderId: input.folderId
        })
      )
    } catch (error: unknown) {
      if (dstHandle) {
        await dstHandle.close().catch(() => {})
        dstHandle = null
      }
      if (srcHandle) {
        await srcHandle.close().catch(() => {})
        srcHandle = null
      }
      await unlink(stagingPath).catch(() => {})
      throw friendlyFileError(error, safeName)
    } finally {
      if (srcHandle) await srcHandle.close().catch(() => {})
      if (dstHandle) await dstHandle.close().catch(() => {})
      if (input.deleteSource) {
        await unlink(input.sourcePath).catch(() => {})
      }
    }
  }

  promoteTemporaryDocument(
    documentId: string,
    options?: PromoteTemporaryDocumentOptions
  ): Promise<DocumentRecord> {
    return this.enqueue(() => this.promoteTemporaryDocumentInternal(documentId, options))
  }

  deleteDocument(documentId: string, temporaryOnly = false): Promise<void> {
    return this.enqueue(() => this.deleteStoredDocument(documentId, temporaryOnly))
  }

  moveToTrash(id: string): Promise<void> {
    return this.enqueue(async () => this.database.moveToTrash(id))
  }

  restoreDocument(id: string): Promise<void> {
    return this.enqueue(async () => {
      const doc = this.database.getTrashedDocument(id)
      await this.readVerifiedCopy(doc)
      this.database.restoreDocument(doc.id)
    })
  }

  purgeDocument(id: string): Promise<void> {
    return this.enqueue(() => this.deleteStoredDocument(id, false, true))
  }

  cleanupTemporaryDocuments(onRemoved?: (documentId: string) => void): Promise<number> {
    return this.enqueue(async () => {
      const removed = this.database.deleteTemporaryDocuments()
      // 按事务实际移除的记录取消任务，队列中已转正的文献不受影响。
      if (onRemoved) for (const doc of removed) onRemoved(doc.id)
      // 运行期间只清理本次移除的副本，其他下载仍可能正在写入 .part 和 .tmp。
      for (const doc of removed) {
        if (!documentIdSchema.safeParse(doc.id).success) continue
        const target = await this.resolveSafeStoredTarget(doc.id, doc.storedFilename, true).catch(() => null)
        if (target) await unlink(target).catch(() => {})
      }
      return removed.length
    })
  }

  cleanupTemporaryDocumentsSync(): number {
    const removed = this.database.deleteTemporaryDocuments()
    try {
      const dirInfo = lstatSync(this.tempLibraryDir, { throwIfNoEntry: false })
      if (dirInfo && dirInfo.isDirectory() && !dirInfo.isSymbolicLink()) {
        for (const entry of readdirSync(this.tempLibraryDir, { withFileTypes: true })) {
          if (entry.isDirectory() || entry.isSymbolicLink()) continue
          if (
            ORPHAN_PDF_PATTERN.test(entry.name) ||
            ORPHAN_TMP_PATTERN.test(entry.name) ||
            WEB_FETCH_PART_PATTERN.test(entry.name)
          ) {
            try {
              unlinkSync(resolve(this.tempLibraryDir, entry.name))
            } catch {
              // 忽略个别残余文件删除失败
            }
          }
        }
      }
    } catch {
      // 忽略目录不可读异常
    }
    return removed.length
  }

  cleanupOrphanFiles(): Promise<void> {
    return this.enqueue(() => this.runOrphanCleanup())
  }

  resetLibrary(): Promise<ResetLibraryResult> {
    return this.enqueue(async () => {
      const summary = this.database.resetLibrary()
      await this.runOrphanCleanup()
      return summary
    })
  }

  private async readSnapshot(sourcePath: string, displayName?: string): Promise<Buffer> {
    const prefix = labelPrefix(displayName)
    if (extname(sourcePath).toLowerCase() !== '.pdf') {
      throw new Error(`${prefix}请选择扩展名为 .pdf 的文件。`)
    }
    const handle = await open(sourcePath, constants.O_RDONLY)
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new Error(`${prefix}所选项目不是普通 PDF 文件。`)
      if (!validatePdfSize(before.size)) {
        throw new Error(
          before.size === 0
            ? `${prefix}PDF 文件为空（0 B）。`
            : `${prefix}超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(before.size)}）。`
        )
      }
      const bytes = Buffer.alloc(before.size)
      let position = 0
      while (position < bytes.length) {
        const result = await handle.read(bytes, position, bytes.length - position, position)
        if (result.bytesRead === 0) throw new Error(`${prefix}PDF 在读取过程中发生变化，请稍后重试。`)
        position += result.bytesRead
      }
      const extra = await handle.read(Buffer.alloc(1), 0, 1, position)
      const after = await handle.stat()
      if (extra.bytesRead !== 0 || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
        throw new Error(`${prefix}PDF 在读取过程中发生变化，请稍后重试。`)
      }
      if (!validatePdfHeader(bytes)) {
        throw new Error(`${prefix}文件内容不是有效 PDF：缺少合法 PDF 文件头。`)
      }
      return bytes
    } finally { await handle.close() }
  }

  private async importSnapshot(sourcePath: string): Promise<ImportResult> {
    const originalFilename = basename(sourcePath) || undefined
    let bytes: Buffer
    try {
      bytes = await this.readSnapshot(sourcePath, originalFilename)
    } catch (error: unknown) {
      throw friendlyFileError(error, originalFilename)
    }
    return this.commitPdfBytes(basename(sourcePath), bytes)
  }

  private async importBytesSnapshot(originalFilename: string, bytes: Uint8Array): Promise<ImportResult> {
    const safeName = validateDroppedFilename(originalFilename)
    if (!(bytes instanceof Uint8Array)) throw new Error(`「${safeName}」导入失败：无效的文件内容。`)
    if (!validatePdfSize(bytes.byteLength)) {
      throw new Error(
        bytes.byteLength === 0
          ? `「${safeName}」导入失败：PDF 文件为空（0 B）。`
          : `「${safeName}」超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(bytes.byteLength)}）。`
      )
    }
    const snapshot = Buffer.from(bytes)
    if (!validatePdfHeader(snapshot)) {
      throw new Error(`「${safeName}」导入失败：文件内容不是有效 PDF，缺少合法 PDF 文件头。`)
    }
    return this.commitPdfBytes(safeName, snapshot)
  }

  private async commitStagedFile(input: {
    stagingPath: string
    originalFilename: string
    sha256: string
    byteSize: number
    temporary: boolean
    sourceUrl: string | null
    title?: string
    tags?: string[]
    folderId?: string | null
  }): Promise<ImportResult> {
    let stagingPending: string | null = input.stagingPath
    let storedPath: string | null = null
    let committed = false
    try {
      const existing = this.database.getByHash(input.sha256)
      if (existing) {
        await this.readPdfBytes(existing.id)
        if (stagingPending) {
          await unlink(stagingPending).catch(() => {})
          stagingPending = null
        }
        if (!existing.isTemporary) {
          return { status: 'existing', document: toPublicDocumentRecord(existing) }
        }
        if (input.temporary) {
          return {
            status: 'existing',
            document: this.database.touchTemporaryDocument(existing.id)
          }
        }
        const promoted = await this.promoteTemporaryDocumentInternal(existing.id, {
          ...(input.title?.trim() ? { displayTitle: input.title.trim().slice(0, 200) } : {}),
          ...(input.tags ? { tags: dedupeTags(input.tags) } : {}),
          ...(input.folderId !== undefined ? { folderId: input.folderId } : {})
        })
        return { status: 'imported', document: promoted }
      }

      const bytes = await readFile(input.stagingPath)
      let pageCount: number
      try {
        pageCount = pageNumberSchema.parse(await this.validatePdf(new Uint8Array(bytes)))
      } catch (error: unknown) {
        const raw = error instanceof Error ? error.message : ''
        const detail = /[\u4e00-\u9fff]/.test(raw) ? raw : '无法解析 PDF，文件可能已损坏或格式不受支持。'
        throw new Error(detail.startsWith('「') ? detail : `「${input.originalFilename}」导入失败：${detail}`)
      }

      const id = randomUUID()
      const storedFilename = `${id}.pdf`
      const targetDir = this.directoryForDocument(input.temporary)
      await mkdir(targetDir, { recursive: true })
      storedPath = join(targetDir, storedFilename)
      await rename(input.stagingPath, storedPath)
      stagingPending = null

      const titleFromFile = input.originalFilename.replace(/\.pdf$/i, '') || input.originalFilename
      const cleanTitle = input.title?.trim().slice(0, 200) || titleFromFile
      const cleanTags = dedupeTags(input.tags)
      const document = this.database.insertDocument({
        id,
        sha256: input.sha256,
        originalFilename: input.originalFilename,
        displayTitle: cleanTitle,
        storedFilename,
        byteSize: input.byteSize,
        pageCount,
        importedAt: new Date().toISOString(),
        tags: cleanTags,
        folderId: input.folderId ?? null,
        isTemporary: input.temporary,
        sourceUrl: input.sourceUrl
      })
      committed = true
      return { status: 'imported', document }
    } catch (error: unknown) {
      const cleanupPaths = [stagingPending, !committed ? storedPath : null].filter((path): path is string => path !== null)
      await Promise.allSettled(cleanupPaths.map(path => unlink(path)))
      throw friendlyFileError(error, input.originalFilename)
    }
  }

  private async promoteTemporaryDocumentInternal(
    documentId: string,
    options?: PromoteTemporaryDocumentOptions
  ): Promise<DocumentRecord> {
    const id = documentIdSchema.parse(documentId)
    const document = this.database.getDocument(id)
    if (!document) throw new Error('文献不存在，请重新选择文献。')
    if (options?.folderId !== undefined && options.folderId !== null && !this.database.getFolder(options.folderId)) {
      throw new Error('目标分类文件夹不存在。')
    }
    if (!document.isTemporary) {
      return this.database.promoteTemporaryDocument(id, options)
    }

    const sourcePath = await this.checkedStoredPath(id, document.storedFilename, true)
    const bytes = await this.readSnapshot(sourcePath, document.originalFilename)
    if (createHash('sha256').update(bytes).digest('hex') !== document.sha256) {
      throw new Error('临时文献副本已损坏，请重新加载后再收入文献库。')
    }

    await mkdir(this.libraryDir, { recursive: true })
    const destPath = join(this.libraryDir, document.storedFilename)
    await moveFileAcrossDirs(sourcePath, destPath, this.libraryDir)
    try {
      return this.database.promoteTemporaryDocument(id, options)
    } catch (error: unknown) {
      await moveFileAcrossDirs(destPath, sourcePath, this.tempLibraryDir).catch(() => {})
      throw error
    }
  }

  private async commitPdfBytes(originalFilename: string, bytes: Buffer): Promise<ImportResult> {
    let temporaryPath: string | null = null
    let storedPath: string | null = null
    let committed = false
    try {
      if (!validatePdfSize(bytes.length)) {
        throw new Error(
          bytes.length === 0
            ? `「${originalFilename}」导入失败：PDF 文件为空（0 B）。`
            : `「${originalFilename}」超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(bytes.length)}）。`
        )
      }
      if (!validatePdfHeader(bytes)) {
        throw new Error(`「${originalFilename}」导入失败：文件内容不是有效 PDF，缺少合法 PDF 文件头。`)
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const existing = this.database.getByHash(sha256)
      if (existing) {
        await this.readPdfBytes(existing.id)
        if (existing.isTemporary) {
          const promoted = await this.promoteTemporaryDocumentInternal(existing.id)
          return { status: 'imported', document: promoted }
        }
        return {
          status: 'existing',
          document: toPublicDocumentRecord(existing)
        }
      }
      let pageCount: number
      try {
        pageCount = pageNumberSchema.parse(await this.validatePdf(new Uint8Array(bytes)))
      } catch (error: unknown) {
        const raw = error instanceof Error ? error.message : ''
        const detail = /[\u4e00-\u9fff]/.test(raw) ? raw : '无法解析 PDF，文件可能已损坏或格式不受支持。'
        throw new Error(detail.startsWith('「') ? detail : `「${originalFilename}」导入失败：${detail}`)
      }
      const id = randomUUID()
      const storedFilename = `${id}.pdf`
      await mkdir(this.libraryDir, { recursive: true })
      temporaryPath = join(this.libraryDir, `.${id}.tmp`)
      storedPath = join(this.libraryDir, storedFilename)
      const temporaryFile = await open(temporaryPath, 'wx', 0o600)
      try {
        await temporaryFile.writeFile(bytes)
        await temporaryFile.sync()
      } finally { await temporaryFile.close() }
      await rename(temporaryPath, storedPath)
      temporaryPath = null
      const document = this.database.insertDocument({
        id,
        sha256,
        originalFilename,
        displayTitle: originalFilename.replace(/\.pdf$/i, '') || originalFilename,
        storedFilename,
        byteSize: bytes.length,
        pageCount,
        importedAt: new Date().toISOString()
      })
      committed = true
      return { status: 'imported', document }
    } catch (error: unknown) {
      const cleanupPaths = [temporaryPath, !committed ? storedPath : null].filter((path): path is string => path !== null)
      const cleanupResults = await Promise.allSettled(cleanupPaths.map(path => unlink(path)))
      const failed = cleanupResults.some(result => result.status === 'rejected' && !isErrno(result.reason, 'ENOENT'))
      if (failed) throw new Error('导入未完成，且无法清理文献库中的临时副本。请检查磁盘权限后重试。')
      throw friendlyFileError(error, originalFilename)
    }
  }

  private async assertInsideDir(rootDir: string, targetPath: string): Promise<void> {
    const root = await realpath(rootDir)
    const resolved = await realpath(targetPath)
    const local = relative(root, resolved)
    if (!local || local.startsWith('..') || isAbsolute(local) || resolve(root, local) !== resolved) {
      throw new Error('文献库路径无效。')
    }
  }

  private async checkedStoredPath(id: string, storedFilename: string, isTemporary = false): Promise<string> {
    if (storedFilename !== `${id}.pdf`) throw new Error('文献存储记录无效，请检查文献库。')
    const baseDir = this.directoryForDocument(isTemporary)
    const path = resolve(baseDir, storedFilename)
    const information = await lstat(path)
    if (!information.isFile() || information.isSymbolicLink()) throw new Error('文献库副本不是普通 PDF 文件。')
    await this.assertInsideDir(baseDir, path)
    return path
  }

  private async resolveSafeStoredTarget(
    id: string,
    storedFilename: string,
    isTemporary = false
  ): Promise<string | null> {
    if (storedFilename !== `${id}.pdf`) throw new Error('文献存储记录无效，请检查文献库。')
    const baseDir = this.directoryForDocument(isTemporary)
    const targetPath = resolve(baseDir, storedFilename)
    const directory = await lstat(baseDir).catch((error: unknown) => {
      if (isErrno(error, 'ENOENT')) return null
      throw error
    })
    if (!directory) return null
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('文献存储目录无效。')
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(targetPath)
    } catch (error: unknown) {
      if (isErrno(error, 'ENOENT')) return null
      throw error
    }
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('文献库副本不是普通 PDF 文件。')
    await this.assertInsideDir(baseDir, targetPath)
    return targetPath
  }

  private async deleteStoredDocument(documentId: string, temporaryOnly: boolean, trashOnly = false): Promise<void> {
    const id = documentIdSchema.parse(documentId)
    const document = trashOnly ? this.database.getTrashedDocument(id) : this.database.getDocument(id)
    if (!document) throw new Error('文献不存在，请重新选择文献。')
    // 与转正共用串行队列，在实际删除时重新判断归属。
    if (temporaryOnly && !document.isTemporary) throw new Error('该文献已收入正式文献库，已保留副本。')
    try {
      const targetPath = await this.resolveSafeStoredTarget(id, document.storedFilename, document.isTemporary)
      this.database.deleteDocument(id, trashOnly)
      if (targetPath) {
        try {
          await unlink(targetPath)
        } catch (error: unknown) {
          if (!isErrno(error, 'ENOENT')) throw error
        }
      }
    } catch (error: unknown) {
      throw friendlyFileError(error, document.originalFilename)
    }
  }

  private async cleanDirectoryOrphans(dir: string, validFilenames: Set<string>, includeParts: boolean): Promise<void> {
    let dirInfo: Awaited<ReturnType<typeof lstat>>
    try {
      dirInfo = await lstat(dir)
    } catch (error: unknown) {
      if (isErrno(error, 'ENOENT')) return
      throw error
    }
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) return

    const root = await realpath(dir)
    let entries: Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error: unknown) {
      if (isErrno(error, 'ENOENT')) return
      throw error
    }

    for (const entry of entries) {
      const isTmp = ORPHAN_TMP_PATTERN.test(entry.name)
      const isPart = includeParts && WEB_FETCH_PART_PATTERN.test(entry.name)
      const isOrphanPdf = ORPHAN_PDF_PATTERN.test(entry.name) && !validFilenames.has(entry.name)
      if (!isTmp && !isOrphanPdf && !isPart) continue
      if (entry.isDirectory() || entry.isSymbolicLink()) continue

      const candidatePath = resolve(dir, entry.name)
      try {
        const info = await lstat(candidatePath)
        if (!info.isFile() || info.isSymbolicLink()) continue
        const resolved = await realpath(candidatePath)
        const local = relative(root, resolved)
        if (!local || local.startsWith('..') || isAbsolute(local) || resolve(root, local) !== resolved) continue
        await unlink(candidatePath)
      } catch (error: unknown) {
        if (isErrno(error, 'ENOENT')) continue
      }
    }
  }

  private async cleanTempDirOrphans(): Promise<void> {
    await this.cleanDirectoryOrphans(this.tempLibraryDir, this.database.listTemporaryFilenames(), true)
  }

  private async runOrphanCleanup(): Promise<void> {
    await this.cleanDirectoryOrphans(this.libraryDir, this.database.listStoredFilenames(), false)
    await this.cleanTempDirOrphans()
  }

  async readPdfBytes(documentId: string): Promise<Uint8Array> {
    try {
      const id = documentIdSchema.parse(documentId)
      const document = this.database.getDocument(id)
      if (!document) throw new Error('文献不存在，请重新选择文献。')
      return await this.readVerifiedCopy(document)
    } catch (error: unknown) { throw friendlyFileError(error) }
  }

  private async readVerifiedCopy(document: StoredDocumentRecord): Promise<Uint8Array> {
    const path = await this.checkedStoredPath(document.id, document.storedFilename, document.isTemporary)
    const bytes = await this.readSnapshot(path)
    if (!validatePdfSize(bytes.length) || !validatePdfHeader(bytes) || createHash('sha256').update(bytes).digest('hex') !== document.sha256) {
      throw new Error('文献库中的 PDF 副本已损坏或被修改，请检查本地文献库。')
    }
    return new Uint8Array(bytes)
  }
}

async function moveFileAcrossDirs(srcPath: string, destPath: string, destDir: string): Promise<void> {
  try {
    await rename(srcPath, destPath)
  } catch (error: unknown) {
    if (!isErrno(error, 'EXDEV')) throw error
    const tmpPath = join(destDir, `.${randomUUID()}.tmp`)
    let src: Awaited<ReturnType<typeof open>> | null = null
    let dst: Awaited<ReturnType<typeof open>> | null = null
    try {
      src = await open(srcPath, constants.O_RDONLY)
      dst = await open(tmpPath, 'wx', 0o600)
      const chunk = Buffer.allocUnsafe(STREAM_COPY_CHUNK_BYTES)
      while (true) {
        const res = await src.read(chunk, 0, chunk.length, null)
        if (res.bytesRead === 0) break
        let off = 0
        while (off < res.bytesRead) {
          const w = await dst.write(chunk, off, res.bytesRead - off)
          if (w.bytesWritten <= 0) throw new Error('跨盘移动文献失败。')
          off += w.bytesWritten
        }
      }
      await dst.sync()
      await dst.close()
      dst = null
      await src.close()
      src = null
      await rename(tmpPath, destPath)
      await unlink(srcPath)
    } catch (err: unknown) {
      if (dst) await dst.close().catch(() => {})
      if (src) await src.close().catch(() => {})
      await unlink(tmpPath).catch(() => {})
      throw err
    }
  }
}
