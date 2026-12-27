import Database from 'better-sqlite3'
import { ResearchStore } from './database/research'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import type {
  AiChatMessageRecord,
  AiChatRole,
  AiMessageCitation,
  AnnotationColor,
  AnnotationPage,
  AnnotationRecord,
  AnnotationRect,
  CreateAnnotationInput,
  CreateFolderInput,
  DocumentPageTranslations,
  DocumentRagStatus,
  DocumentRecord,
  GlossaryEntry,
  IndexOriginalPagesInput,
  LibraryFolder,
  LibrarySearchHit,
  LibrarySearchScope,
  OriginalIndexState,
  RagChunkRect,
  ReaderState,
  ReadingStatus,
  ResetLibraryResult,
  TranslatedBlockRecord,
  UpdateAnnotationInput,
  UpdateDocumentMetaInput,
  UpdateFolderInput,
  UpsertDocumentRagChunksInput
} from '../../shared/contracts'
import { buildRagSearchTokens } from '../../shared/rag-tokens'
import {
  additionalAnnotationPagesSchema,
  annotationIdSchema,
  chatSessionKeySchema,
  createAnnotationInputSchema,
  createFolderInputSchema,
  displayTitleSchema,
  documentIdSchema,
  folderIdSchema,
  glossaryEntrySchema,
  indexOriginalPagesInputSchema,
  pageNumberSchema,
  readerStateSchema,
  readingStatusSchema,
  updateAnnotationInputSchema,
  updateDocumentMetaInputSchema,
  updateFolderInputSchema,
  upsertDocumentRagChunksInputSchema
} from '../../shared/schemas'
import { migrateDatabase } from './database/migrations'
import { parseTagsJson } from './database/document-tags'
import { searchLibrary } from './database/library-search'

export const DOC_SUMMARY_SETTING_PREFIX = 'doc.summary.v1:'
export const QUICK_TRANSLATE_CACHE_KEY = 'quickTranslate.cache.v1'

export interface StoredRagChunk {
  chunkId: string
  documentId: string
  pageNumber: number
  chunkOrder: number
  blockKey: string
  sectionKind: string
  sectionHeading: string
  text: string
  searchTokens: string
  sentenceIds: string[]
  rects: RagChunkRect[]
  sourceHash: string
  updatedAt: string
}

export interface StoredDocumentRecord extends DocumentRecord {
  sha256: string
  storedFilename: string
  isTemporary?: boolean
  sourceUrl?: string | null
}

export type InsertDocumentInput = Omit<
  StoredDocumentRecord,
  'starred' | 'tags' | 'folderId' | 'readingStatus' | 'isTemporary' | 'sourceUrl'
> & {
  starred?: boolean
  tags?: string[]
  folderId?: string | null
  readingStatus?: ReadingStatus
  isTemporary?: boolean
  sourceUrl?: string | null
}

export interface StoredTranslationCacheRow {
  documentId: string
  pageNumber: number
  blockId: string
  sourceHash: string
  targetLanguage: string
  providerSignature: string
  translatedText: string
  updatedAt: string
}

const storedDocumentSchema = z.object({
  id: documentIdSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  originalFilename: z.string().min(1).max(4096),
  displayTitle: z.string().min(1).max(4096),
  storedFilename: z.string().regex(/^[a-f0-9-]{36}\.pdf$/),
  byteSize: z.number().int().positive().max(100 * 1024 * 1024),
  pageCount: pageNumberSchema.nullable(),
  importedAt: z.iso.datetime(),
  starred: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
  folderId: folderIdSchema.nullable().default(null),
  readingStatus: readingStatusSchema.default('unread'),
  isTemporary: z.boolean().default(false),
  sourceUrl: z.string().max(1500).nullable().default(null)
}).strict()

interface DocumentRow {
  id: string
  sha256: string
  original_filename: string
  display_title: string
  stored_filename: string
  byte_size: number
  page_count: number | null
  imported_at: string
  starred?: number
  tags_json?: string
  folder_id?: string | null
  reading_status?: string | null
  is_temporary?: number
  source_url?: string | null
}

interface FolderRow {
  id: string
  parent_id: string | null
  name: string
  faculty_id: string
  context_summary: string
  glossary_json: string
  inherit_global_glossary: number
  created_at: string
  updated_at: string
}

interface ReaderStateRow {
  document_id: string
  page_number: number
  scale: number
  updated_at: string
}

interface TranslationCacheRow {
  block_id: string
  source_hash: string
  translated_text: string
  provider_signature: string
  updated_at: string
}

interface AnnotationRow {
  id: string
  document_id: string
  page_number: number
  color: AnnotationColor
  quote_text: string
  note: string
  rects_json: string
  sentence_ids_json: string
  additional_pages_json: string
  created_at: string
  updated_at: string
}

function toAnnotationRecord(row: AnnotationRow): AnnotationRecord {
  const additionalPages = row.additional_pages_json === '[]'
    ? undefined
    : additionalAnnotationPagesSchema.parse(JSON.parse(row.additional_pages_json))
  let rects: AnnotationRect[] = []
  let sentenceIds: string[] = []
  try {
    const parsedRects = JSON.parse(row.rects_json) as unknown
    if (Array.isArray(parsedRects)) {
      rects = parsedRects as AnnotationRect[]
    }
  } catch {
    rects = []
  }
  try {
    const parsedIds = JSON.parse(row.sentence_ids_json) as unknown
    if (Array.isArray(parsedIds)) {
      sentenceIds = parsedIds.filter((v): v is string => typeof v === 'string')
    }
  } catch {
    sentenceIds = []
  }
  return {
    id: row.id,
    documentId: row.document_id,
    pageNumber: row.page_number,
    color: row.color,
    quoteText: row.quote_text,
    note: row.note,
    rects,
    sentenceIds,
    ...(additionalPages?.length ? { additionalPages } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function parseFolderGlossaryJson(raw: string | undefined): GlossaryEntry[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: GlossaryEntry[] = []
    for (const item of parsed) {
      const checked = glossaryEntrySchema.safeParse(item)
      if (checked.success) out.push(checked.data)
    }
    return out
  } catch {
    return []
  }
}

function dedupeFolderGlossary(entries: readonly GlossaryEntry[]): GlossaryEntry[] {
  const seen = new Set<string>()
  const out: GlossaryEntry[] = []
  for (const item of entries) {
    const key = item.source.trim().toLowerCase()
    if (!key || seen.has(key) || out.length >= 200) continue
    seen.add(key)
    out.push({ source: item.source.trim(), target: item.target.trim() })
  }
  return out
}

function toLibraryFolder(row: FolderRow): LibraryFolder {
  return {
    id: row.id,
    parentId: row.parent_id ?? null,
    name: row.name,
    facultyId: row.faculty_id ?? '',
    contextSummary: row.context_summary ?? '',
    glossary: parseFolderGlossaryJson(row.glossary_json),
    inheritGlobalGlossary: Boolean(row.inherit_global_glossary),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

interface RagChunkRow {
  chunk_id: string
  document_id: string
  page_number: number
  chunk_order: number
  block_key: string
  section_kind: string
  section_heading: string
  text: string
  search_tokens: string
  sentence_ids_json: string
  rects_json: string
  source_hash: string
  updated_at: string
}

function parseCitationsJson(raw: string | undefined): AiMessageCitation[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: AiMessageCitation[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      if (
        typeof obj.refId !== 'string' ||
        typeof obj.documentId !== 'string' ||
        typeof obj.pageNumber !== 'number' ||
        typeof obj.quoteText !== 'string'
      ) {
        continue
      }
      out.push({
        refId: obj.refId,
        index: typeof obj.index === 'number' && Number.isFinite(obj.index) ? Math.trunc(obj.index) : 0,
        documentId: obj.documentId,
        documentTitle: typeof obj.documentTitle === 'string' ? obj.documentTitle : '',
        ...(typeof obj.paneLabel === 'string' && obj.paneLabel ? { paneLabel: obj.paneLabel } : {}),
        pageNumber: Math.max(1, Math.trunc(obj.pageNumber)),
        blockKey: typeof obj.blockKey === 'string' ? obj.blockKey : '',
        ...(typeof obj.sectionHeading === 'string' && obj.sectionHeading ? { sectionHeading: obj.sectionHeading } : {}),
        quoteText: obj.quoteText,
        ...(Array.isArray(obj.matchedQuotes)
          ? {
              matchedQuotes: obj.matchedQuotes.filter(
                (v): v is string => typeof v === 'string' && v.trim().length > 0
              )
            }
          : {}),
        sentenceIds: Array.isArray(obj.sentenceIds)
          ? obj.sentenceIds.filter((v): v is string => typeof v === 'string')
          : [],
        rects: Array.isArray(obj.rects) ? (obj.rects as RagChunkRect[]) : []
      })
    }
    return out
  } catch {
    return []
  }
}

function toStoredRagChunk(row: RagChunkRow): StoredRagChunk {
  let sentenceIds: string[] = []
  let rects: RagChunkRect[] = []
  try {
    const parsed = JSON.parse(row.sentence_ids_json) as unknown
    if (Array.isArray(parsed)) {
      sentenceIds = parsed.filter((v): v is string => typeof v === 'string')
    }
  } catch {
    sentenceIds = []
  }
  try {
    const parsed = JSON.parse(row.rects_json) as unknown
    if (Array.isArray(parsed)) {
      rects = parsed as RagChunkRect[]
    }
  } catch {
    rects = []
  }
  return {
    chunkId: row.chunk_id,
    documentId: row.document_id,
    pageNumber: row.page_number,
    chunkOrder: row.chunk_order,
    blockKey: row.block_key,
    sectionKind: row.section_kind,
    sectionHeading: row.section_heading,
    text: row.text,
    searchTokens: row.search_tokens,
    sentenceIds,
    rects,
    sourceHash: row.source_hash,
    updatedAt: row.updated_at
  }
}

function toStoredDocument(row: DocumentRow): StoredDocumentRecord {
  const readingStatus: ReadingStatus =
    row.reading_status === 'reading' || row.reading_status === 'done' ? row.reading_status : 'unread'
  return {
    id: row.id,
    sha256: row.sha256,
    originalFilename: row.original_filename,
    displayTitle: row.display_title,
    storedFilename: row.stored_filename,
    byteSize: row.byte_size,
    pageCount: row.page_count,
    importedAt: row.imported_at,
    starred: Boolean(row.starred),
    tags: parseTagsJson(row.tags_json),
    folderId: row.folder_id ?? null,
    readingStatus,
    isTemporary: Boolean(row.is_temporary),
    sourceUrl: row.source_url ?? null
  }
}

function toPublicDocument(record: StoredDocumentRecord): DocumentRecord {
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

/** 数据库位置由主进程以 userData 路径注入；本服务不依赖安装目录。 */
export class LibraryDatabase {
  private readonly database: Database.Database
  readonly research: ResearchStore

  constructor(filename: string, options?: { fileMustExist?: boolean }) {
    if (filename !== ':memory:' && !options?.fileMustExist) mkdirSync(dirname(filename), { recursive: true })
    this.database = new Database(filename, options)
    try {
      this.database.pragma('foreign_keys = ON')
      this.database.pragma('journal_mode = WAL')
      this.database.pragma('busy_timeout = 5000')
      migrateDatabase(this.database)
      this.research = new ResearchStore(this.database)
    } catch (error: unknown) {
      this.database.close()
      throw error
    }
  }

  verifyIntegrity(): void {
    if (this.database.pragma('integrity_check', { simple: true }) !== 'ok' ||
        (this.database.pragma('foreign_key_check') as unknown[]).length > 0) {
      throw new Error('文献数据库未通过完整性校验。')
    }
  }

  listDocuments(): DocumentRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM active_documents WHERE is_temporary = 0 ORDER BY imported_at DESC, id')
      .all() as DocumentRow[]
    return rows.map(row => toPublicDocument(toStoredDocument(row)))
  }

  listStoredDocuments(includeTrash = false): StoredDocumentRecord[] {
    const rows = this.database
      .prepare(`SELECT * FROM ${includeTrash ? 'documents' : 'active_documents'} WHERE is_temporary = 0 ORDER BY imported_at DESC, id`)
      .all() as DocumentRow[]
    return rows.map(toStoredDocument)
  }

  listStoredFilenames(): Set<string> {
    const rows = this.database
      .prepare('SELECT stored_filename FROM documents WHERE is_temporary = 0')
      .all() as Array<{ stored_filename: string }>
    return new Set(rows.map(row => row.stored_filename))
  }

  listTemporaryDocuments(): DocumentRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM documents WHERE is_temporary = 1 ORDER BY imported_at DESC, id')
      .all() as DocumentRow[]
    return rows.map(row => toPublicDocument(toStoredDocument(row)))
  }

  listStoredTemporaryDocuments(): StoredDocumentRecord[] {
    const rows = this.database
      .prepare('SELECT * FROM documents WHERE is_temporary = 1 ORDER BY imported_at DESC, id')
      .all() as DocumentRow[]
    return rows.map(toStoredDocument)
  }

  listTemporaryFilenames(): Set<string> {
    const rows = this.database
      .prepare('SELECT stored_filename FROM documents WHERE is_temporary = 1')
      .all() as Array<{ stored_filename: string }>
    return new Set(rows.map(row => row.stored_filename))
  }

  getDocument(id: string): StoredDocumentRecord | null {
    const documentId = documentIdSchema.parse(id)
    const row = this.database.prepare('SELECT * FROM active_documents WHERE id = ?').get(documentId) as DocumentRow | undefined
    return row ? toStoredDocument(row) : null
  }

  listTrash() {
    const rows = this.database.prepare(`
      SELECT d.*, t.removed_at,
        (SELECT COUNT(*) FROM annotations a WHERE a.document_id = d.id) AS notes,
        (SELECT COUNT(DISTINCT page_number) FROM translation_cache c WHERE c.document_id = d.id) AS pages
      FROM document_trash t JOIN documents d ON d.id = t.document_id ORDER BY t.removed_at DESC, d.id
    `).all() as Array<DocumentRow & { removed_at: string; notes: number; pages: number }>
    return rows.map(row => ({
      ...toPublicDocument(toStoredDocument(row)), removedAt: row.removed_at,
      annotationCount: row.notes, translatedPages: row.pages
    }))
  }

  getTrashedDocument(id: string): StoredDocumentRecord {
    const row = this.database.prepare(`
      SELECT d.* FROM documents d JOIN document_trash t ON d.id = t.document_id
      WHERE d.id = ? AND d.is_temporary = 0
    `).get(documentIdSchema.parse(id)) as DocumentRow | undefined
    if (!row) throw new Error('该文献已不在回收站。')
    return toStoredDocument(row)
  }

  moveToTrash(id: string): void {
    const document = this.requireDocument(id)
    if (document.isTemporary) throw new Error('临时文献不能移入回收站。')
    this.database.transaction(() => {
      this.database.prepare('INSERT INTO document_trash (document_id, removed_at) VALUES (?, ?)')
        .run(document.id, new Date().toISOString())
      this.research.invalidate(document.id)
    })()
  }

  restoreDocument(id: string): void {
    const doc = this.getTrashedDocument(id)
    this.database.transaction(() => {
      this.database.prepare('DELETE FROM document_trash WHERE document_id = ?').run(doc.id)
      this.research.invalidate(doc.id)
    })()
  }

  getByHash(hash: string): StoredDocumentRecord | null {
    const sha256 = z.string().regex(/^[a-f0-9]{64}$/).parse(hash)
    const row = this.database.prepare('SELECT * FROM documents WHERE sha256 = ?').get(sha256) as DocumentRow | undefined
    if (row && !this.getDocument(row.id)) throw new Error('相同 PDF 在回收站中，请从文献库「更多 → 回收站」恢复。')
    return row ? toStoredDocument(row) : null
  }

  insertDocument(input: InsertDocumentInput): DocumentRecord {
    const record = storedDocumentSchema.parse(input)
    if (record.storedFilename !== `${record.id}.pdf`) throw new Error('文献存储文件名无效。')
    if (record.folderId !== null && !this.getFolder(record.folderId)) {
      throw new Error('目标分类文件夹不存在。')
    }
    this.database.prepare(`
      INSERT INTO documents (id, sha256, original_filename, display_title, stored_filename, byte_size, page_count, imported_at, starred, tags_json, folder_id, reading_status, is_temporary, source_url)
      VALUES (@id, @sha256, @originalFilename, @displayTitle, @storedFilename, @byteSize, @pageCount, @importedAt, @starred, @tagsJson, @folderId, @readingStatus, @isTemporary, @sourceUrl)
    `).run({
      id: record.id,
      sha256: record.sha256,
      originalFilename: record.originalFilename,
      displayTitle: record.displayTitle,
      storedFilename: record.storedFilename,
      byteSize: record.byteSize,
      pageCount: record.pageCount,
      importedAt: record.importedAt,
      starred: record.starred ? 1 : 0,
      tagsJson: JSON.stringify(record.tags),
      folderId: record.folderId,
      readingStatus: record.readingStatus,
      isTemporary: record.isTemporary ? 1 : 0,
      sourceUrl: record.sourceUrl
    })
    return toPublicDocument(record)
  }

  touchTemporaryDocument(id: string): DocumentRecord {
    const document = this.requireDocument(id)
    if (!document.isTemporary) return toPublicDocument(document)
    this.database.prepare('UPDATE documents SET imported_at = ? WHERE id = ?').run(new Date().toISOString(), document.id)
    return toPublicDocument(this.requireDocument(document.id))
  }

  promoteTemporaryDocument(
    id: string,
    options?: { displayTitle?: string; tags?: string[]; folderId?: string | null }
  ): DocumentRecord {
    return this.database.transaction(() => {
      const existing = this.requireDocument(id)
      let nextFolderId = existing.folderId
      if (options?.folderId !== undefined) {
        if (options.folderId !== null && !this.getFolder(options.folderId)) {
          throw new Error('目标分类文件夹不存在。')
        }
        nextFolderId = options.folderId
      }
      const nextTitle =
        options?.displayTitle !== undefined ? displayTitleSchema.parse(options.displayTitle) : existing.displayTitle
      let nextTags = existing.tags
      if (options?.tags !== undefined) {
        const deduped: string[] = []
        const seen = new Set<string>()
        for (const rawTag of options.tags) {
          const clean = rawTag.trim()
          const key = clean.toLowerCase()
          if (!clean || seen.has(key)) continue
          seen.add(key)
          deduped.push(clean)
        }
        nextTags = deduped
      }
      const nextImportedAt = existing.isTemporary ? new Date().toISOString() : existing.importedAt
      this.database
        .prepare(`
          UPDATE documents
          SET is_temporary = 0, display_title = ?, tags_json = ?, folder_id = ?, imported_at = ?
          WHERE id = ?
        `)
        .run(nextTitle, JSON.stringify(nextTags), nextFolderId, nextImportedAt, existing.id)
      return toPublicDocument(this.requireDocument(existing.id))
    })()
  }

  deleteTemporaryDocuments(): StoredDocumentRecord[] {
    return this.database.transaction(() => {
      const rows = this.database.prepare('SELECT * FROM documents WHERE is_temporary = 1').all() as DocumentRow[]
      const records = rows.map(toStoredDocument)
      if (records.length === 0) return []
      const deleteSummary = this.database.prepare('DELETE FROM app_settings WHERE key = ?')
      const deleteChat = this.database.prepare('DELETE FROM chat_messages WHERE session_key = ?')
      const deleteRagFts = this.database.prepare('DELETE FROM document_rag_fts WHERE document_id = ?')
      for (const doc of records) {
        deleteSummary.run(`${DOC_SUMMARY_SETTING_PREFIX}${doc.id}`)
        deleteChat.run(`doc:${doc.id}`)
        deleteRagFts.run(doc.id)
      }
      this.database.prepare('DELETE FROM documents WHERE is_temporary = 1').run()
      return records
    })()
  }

  private requireDocument(id: string): StoredDocumentRecord {
    const document = this.getDocument(id)
    if (!document) throw new Error('文献不存在，请重新选择文献。')
    return document
  }

  updatePageCount(id: string, pageCount: number): void {
    const document = this.requireDocument(id)
    const count = pageNumberSchema.parse(pageCount)
    this.database.transaction(() => {
      this.database.prepare('UPDATE documents SET page_count = ? WHERE id = ?').run(count, document.id)
      if (document.pageCount !== null && count < document.pageCount) {
        this.database.prepare('DELETE FROM original_pages WHERE document_id = ? AND page_number > ?').run(document.id, count)
      }
      this.database.prepare('UPDATE reader_state SET page_number = ? WHERE document_id = ? AND page_number > ?')
        .run(count, document.id, count)
    })()
  }

  renameDocument(id: string, displayTitle: string): DocumentRecord {
    const document = this.requireDocument(id)
    const title = displayTitleSchema.parse(displayTitle)
    const result = this.database.prepare('UPDATE documents SET display_title = ? WHERE id = ?').run(title, document.id)
    if (result.changes !== 1) throw new Error('文献不存在，请重新选择文献。')
    return toPublicDocument(this.requireDocument(document.id))
  }

  deleteDocument(id: string, trashOnly = false): StoredDocumentRecord {
    const document = trashOnly ? this.getTrashedDocument(id) : this.requireDocument(id)
    const tx = this.database.transaction((): StoredDocumentRecord => {
      this.database.prepare('DELETE FROM document_rag_fts WHERE document_id = ?').run(document.id)
      this.research.invalidate(document.id)
      const result = this.database.prepare('DELETE FROM documents WHERE id = ?').run(document.id)
      if (result.changes !== 1) throw new Error('文献不存在，请重新选择文献。')
      this.database.prepare('DELETE FROM app_settings WHERE key = ?').run(`${DOC_SUMMARY_SETTING_PREFIX}${document.id}`)
      this.clearChatMessages(`doc:${document.id}`)
      return document
    })
    return tx()
  }

  getReaderState(id: string): ReaderState | null {
    const document = this.requireDocument(id)
    const row = this.database.prepare('SELECT * FROM reader_state WHERE document_id = ?').get(document.id) as ReaderStateRow | undefined
    return row ? { documentId: row.document_id, pageNumber: row.page_number, scale: row.scale, updatedAt: row.updated_at } : null
  }

  saveReaderState(input: ReaderState): void {
    const state = readerStateSchema.parse(input)
    const document = this.requireDocument(state.documentId)
    if (document.pageCount !== null && state.pageNumber > document.pageCount) throw new Error('阅读页码超出文献页数。')
    this.database.prepare(`
      INSERT INTO reader_state (document_id, page_number, scale, updated_at)
      VALUES (@documentId, @pageNumber, @scale, @updatedAt)
      ON CONFLICT(document_id) DO UPDATE SET page_number = excluded.page_number, scale = excluded.scale, updated_at = excluded.updated_at
    `).run({ ...state, updatedAt: new Date().toISOString() })
  }

  getSetting(key: string): string | null {
    const row = this.database.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined
    return row ? row.value : null
  }

  setSetting(key: string, value: string): void {
    this.database.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, value, new Date().toISOString())
  }

  deleteSetting(key: string): void {
    this.database.prepare('DELETE FROM app_settings WHERE key = ?').run(key)
  }

  getPageTranslations(documentId: string, pageNumber: number, targetLanguage: string): TranslatedBlockRecord[] {
    const document = this.requireDocument(documentId)
    const page = pageNumberSchema.parse(pageNumber)
    const rows = this.database.prepare(`
      SELECT block_id, source_hash, translated_text, provider_signature, updated_at
      FROM translation_cache
      WHERE document_id = ? AND page_number = ? AND target_language = ?
      ORDER BY block_id
    `).all(document.id, page, targetLanguage) as TranslationCacheRow[]
    return rows.map(row => ({
      blockId: row.block_id,
      sourceHash: row.source_hash,
      translatedText: row.translated_text,
      providerSignature: row.provider_signature,
      updatedAt: row.updated_at
    }))
  }

  listDocumentTranslations(documentId: string, targetLanguage: string): DocumentPageTranslations[] {
    const document = this.requireDocument(documentId)
    const rows = this.database.prepare(`
      SELECT page_number, block_id, source_hash, translated_text, provider_signature, updated_at
      FROM translation_cache
      WHERE document_id = ? AND target_language = ?
      ORDER BY page_number ASC, block_id ASC
    `).all(document.id, targetLanguage) as Array<TranslationCacheRow & { page_number: number }>

    const pages: DocumentPageTranslations[] = []
    let current: DocumentPageTranslations | null = null
    for (const row of rows) {
      if (!current || current.pageNumber !== row.page_number) {
        current = { pageNumber: row.page_number, items: [] }
        pages.push(current)
      }
      current.items.push({
        blockId: row.block_id,
        sourceHash: row.source_hash,
        translatedText: row.translated_text,
        providerSignature: row.provider_signature,
        updatedAt: row.updated_at
      })
    }
    return pages
  }

  listLibraryActivity(language: string) {
    return this.database.prepare(`
      SELECT d.id,
        (SELECT count(*) FROM annotations a WHERE a.document_id = d.id) AS annotations,
        (SELECT count(DISTINCT page_number) FROM translation_cache t
          WHERE t.document_id = d.id AND target_language = ?) AS translatedPages
      FROM active_documents d WHERE d.is_temporary = 0
    `).all(language) as Array<{ id: string; annotations: number; translatedPages: number }>
  }

  translationHistory(id: string, page: number, block: string, language: string): TranslatedBlockRecord[] {
    const doc = this.requireDocument(id)
    return this.database.prepare(`
      SELECT block_id AS blockId, source_hash AS sourceHash, translated_text AS translatedText,
        provider_signature AS providerSignature, updated_at AS updatedAt
      FROM translation_revisions WHERE document_id = ? AND page_number = ? AND block_id = ? AND target_language = ?
      ORDER BY id DESC LIMIT 20
    `).all(doc.id, pageNumberSchema.parse(page), block, language) as TranslatedBlockRecord[]
  }

  upsertPageTranslations(
    documentId: string,
    pageNumber: number,
    targetLanguage: string,
    providerSignature: string,
    items: ReadonlyArray<{ blockId: string; sourceHash: string; translatedText: string }>
  ): void {
    if (items.length === 0) return
    const document = this.requireDocument(documentId)
    const page = pageNumberSchema.parse(pageNumber)
    const now = new Date().toISOString()
    const stmt = this.database.prepare(`
      INSERT INTO translation_cache (
        document_id, page_number, block_id, source_hash, target_language, provider_signature, translated_text, updated_at
      )
      VALUES (@documentId, @pageNumber, @blockId, @sourceHash, @targetLanguage, @providerSignature, @translatedText, @updatedAt)
      ON CONFLICT(document_id, page_number, block_id, target_language) DO UPDATE SET
        source_hash = excluded.source_hash,
        provider_signature = excluded.provider_signature,
        translated_text = excluded.translated_text,
        updated_at = CASE WHEN translation_cache.updated_at >= excluded.updated_at
          THEN COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', translation_cache.updated_at, '+0.001 seconds'), excluded.updated_at)
          ELSE excluded.updated_at END
    `)
    // 原子记录被替换的译文，仅切换锁定状态不占历史名额。
    const archive = this.database.prepare(`
      INSERT INTO translation_revisions
        (document_id, page_number, block_id, source_hash, target_language, provider_signature, translated_text, updated_at)
      SELECT document_id, page_number, block_id, source_hash, target_language, provider_signature, translated_text, updated_at
      FROM translation_cache WHERE document_id = ? AND page_number = ? AND block_id = ? AND target_language = ?
        AND translated_text <> ?
    `)
    const trim = this.database.prepare(`
      DELETE FROM translation_revisions WHERE id IN (
        SELECT id FROM translation_revisions WHERE document_id = ? AND page_number = ? AND block_id = ? AND target_language = ?
        ORDER BY id DESC LIMIT -1 OFFSET 20
      )
    `)
    this.database.transaction(() => {
      for (const item of items) {
        const key = [document.id, page, item.blockId, targetLanguage] as const
        if (archive.run(...key, item.translatedText).changes) trim.run(...key)
        stmt.run({
          documentId: document.id,
          pageNumber: page,
          blockId: item.blockId,
          sourceHash: item.sourceHash,
          targetLanguage,
          providerSignature,
          translatedText: item.translatedText,
          updatedAt: now
        })
      }
    })()
  }

  clearDocumentTranslations(documentId: string): void {
    const document = this.requireDocument(documentId)
    this.database.transaction(() => {
      this.database.prepare('DELETE FROM translation_revisions WHERE document_id = ?').run(document.id)
      this.database.prepare('DELETE FROM translation_cache WHERE document_id = ?').run(document.id)
    })()
  }

  listAnnotations(documentId: string): AnnotationRecord[] {
    const document = this.requireDocument(documentId)
    const rows = this.database.prepare(`
      SELECT id, document_id, page_number, color, quote_text, note, rects_json, sentence_ids_json, additional_pages_json, created_at, updated_at
      FROM annotations
      WHERE document_id = ?
      ORDER BY page_number ASC, created_at ASC
    `).all(document.id) as AnnotationRow[]
    return rows.map(toAnnotationRecord)
  }

  private insertAnnotation(input: CreateAnnotationInput, id: string, createdAt: string, updatedAt: string): void {
    const document = this.requireDocument(input.documentId)
    const lastPage = input.additionalPages?.at(-1)?.pageNumber ?? input.pageNumber
    if (document.pageCount !== null && lastPage > document.pageCount) throw new Error('批注页码超出文献页数。')
    this.database.prepare(`
      INSERT INTO annotations (
        id, document_id, page_number, color, quote_text, note, rects_json, sentence_ids_json, additional_pages_json, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      document.id,
      input.pageNumber,
      input.color,
      input.quoteText,
      input.note ?? '',
      JSON.stringify(input.rects),
      JSON.stringify(input.sentenceIds ?? []),
      JSON.stringify(input.additionalPages ?? []),
      createdAt,
      updatedAt
    )
  }

  createAnnotation(input: CreateAnnotationInput): AnnotationRecord {
    const validated = createAnnotationInputSchema.parse(input)
    const now = new Date().toISOString()
    const id = randomUUID()
    this.insertAnnotation(validated, id, now, now)
    const row = this.database.prepare('SELECT * FROM annotations WHERE id = ?').get(id) as AnnotationRow | undefined
    if (!row) throw new Error('批注保存失败。')
    return toAnnotationRecord(row)
  }

  updateAnnotation(input: UpdateAnnotationInput): AnnotationRecord {
    const validated = updateAnnotationInputSchema.parse(input)
    const existing = this.database.prepare('SELECT * FROM annotations WHERE id = ?').get(validated.id) as AnnotationRow | undefined
    if (!existing) throw new Error('批注不存在或已被删除。')
    this.requireDocument(existing.document_id)
    const nextColor = validated.color ?? existing.color
    const nextNote = validated.note !== undefined ? validated.note.trim() : existing.note
    const now = new Date().toISOString()
    this.database.prepare(`
      UPDATE annotations SET color = ?, note = ?, updated_at = ? WHERE id = ?
    `).run(nextColor, nextNote, now, existing.id)
    const row = this.database.prepare('SELECT * FROM annotations WHERE id = ?').get(existing.id) as AnnotationRow
    return toAnnotationRecord(row)
  }

  deleteAnnotation(annotationId: string): void {
    const id = annotationIdSchema.parse(annotationId)
    const result = this.database.prepare('DELETE FROM annotations WHERE id = ? AND document_id IN (SELECT id FROM active_documents)').run(id)
    if (result.changes !== 1) throw new Error('批注不存在或已被删除。')
  }

  updateDocumentMeta(input: UpdateDocumentMetaInput): DocumentRecord {
    const validated = updateDocumentMetaInputSchema.parse(input)
    const existing = this.requireDocument(validated.documentId)
    const nextStarred = validated.starred ?? existing.starred
    let nextTags = existing.tags
    if (validated.tags !== undefined) {
      const deduped: string[] = []
      const seen = new Set<string>()
      for (const rawTag of validated.tags) {
        const clean = rawTag.trim()
        const key = clean.toLowerCase()
        if (!clean || seen.has(key)) continue
        seen.add(key)
        deduped.push(clean)
      }
      nextTags = deduped
    }
    let nextFolderId = existing.folderId
    if (validated.folderId !== undefined) {
      if (validated.folderId !== null && !this.getFolder(validated.folderId)) {
        throw new Error('目标分类文件夹不存在。')
      }
      nextFolderId = validated.folderId
    }
    const nextReadingStatus = validated.readingStatus ?? existing.readingStatus
    this.database
      .prepare('UPDATE documents SET starred = ?, tags_json = ?, folder_id = ?, reading_status = ? WHERE id = ?')
      .run(nextStarred ? 1 : 0, JSON.stringify(nextTags), nextFolderId, nextReadingStatus, existing.id)
    return toPublicDocument(this.requireDocument(existing.id))
  }

  private getFolderDepthMap(): Map<string, FolderRow> {
    const rows = this.database
      .prepare('SELECT * FROM folders ORDER BY created_at ASC, name ASC')
      .all() as FolderRow[]
    return new Map(rows.map(row => [row.id, row]))
  }

  private measureAncestorDepth(folderId: string | null, folderMap: Map<string, FolderRow>): number {
    let depth = 0
    let cursor: string | null = folderId
    const visited = new Set<string>()
    while (cursor) {
      if (visited.has(cursor)) {
        throw new Error('检测到分类文件夹循环层级。')
      }
      visited.add(cursor)
      const row = folderMap.get(cursor)
      if (!row) break
      depth += 1
      cursor = row.parent_id ?? null
    }
    return depth
  }

  private collectDescendantIds(rootId: string, folderMap: Map<string, FolderRow>): string[] {
    const childrenByParent = new Map<string, string[]>()
    for (const row of folderMap.values()) {
      if (!row.parent_id) continue
      const list = childrenByParent.get(row.parent_id)
      if (list) list.push(row.id)
      else childrenByParent.set(row.parent_id, [row.id])
    }
    const collected: string[] = [rootId]
    const queue: string[] = [rootId]
    const seen = new Set<string>([rootId])
    while (queue.length > 0) {
      const current = queue.shift()!
      for (const childId of childrenByParent.get(current) ?? []) {
        if (seen.has(childId)) continue
        seen.add(childId)
        collected.push(childId)
        queue.push(childId)
      }
    }
    return collected
  }

  private measureSubtreeHeight(rootId: string, folderMap: Map<string, FolderRow>): number {
    const childrenByParent = new Map<string, string[]>()
    for (const row of folderMap.values()) {
      if (!row.parent_id) continue
      const list = childrenByParent.get(row.parent_id)
      if (list) list.push(row.id)
      else childrenByParent.set(row.parent_id, [row.id])
    }
    const visit = (id: string, depth: number, visited: Set<string>): number => {
      let maxDepth = depth
      for (const childId of childrenByParent.get(id) ?? []) {
        if (visited.has(childId)) continue
        visited.add(childId)
        maxDepth = Math.max(maxDepth, visit(childId, depth + 1, visited))
      }
      return maxDepth
    }
    return visit(rootId, 1, new Set([rootId]))
  }

  listFolders(): LibraryFolder[] {
    const rows = this.database
      .prepare('SELECT * FROM folders ORDER BY created_at ASC, name ASC')
      .all() as FolderRow[]
    return rows.map(toLibraryFolder)
  }

  getFolder(id: string): LibraryFolder | null {
    const folderId = folderIdSchema.parse(id)
    const row = this.database.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow | undefined
    return row ? toLibraryFolder(row) : null
  }

  createFolder(input: CreateFolderInput): LibraryFolder {
    const validated = createFolderInputSchema.parse(input)
    const parentId = validated.parentId ?? null
    const folderMap = this.getFolderDepthMap()
    if (parentId !== null) {
      if (!folderMap.has(parentId)) {
        throw new Error('上级分类文件夹不存在。')
      }
      const parentDepth = this.measureAncestorDepth(parentId, folderMap)
      if (parentDepth + 1 > 4) {
        throw new Error('分类文件夹层级最多支持 4 级。')
      }
    }

    const now = new Date().toISOString()
    const id = randomUUID()
    const glossary = dedupeFolderGlossary(validated.glossary ?? [])
    this.database
      .prepare(`
        INSERT INTO folders (
          id, parent_id, name, faculty_id, context_summary, glossary_json, inherit_global_glossary, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        parentId,
        validated.name,
        validated.facultyId ?? '',
        validated.contextSummary ?? '',
        JSON.stringify(glossary),
        validated.inheritGlobalGlossary ? 1 : 0,
        now,
        now
      )
    const created = this.getFolder(id)
    if (!created) throw new Error('分类文件夹创建失败。')
    return created
  }

  updateFolder(input: UpdateFolderInput): LibraryFolder {
    const validated = updateFolderInputSchema.parse(input)
    const existing = this.getFolder(validated.id)
    if (!existing) throw new Error('分类文件夹不存在或已被删除。')

    const folderMap = this.getFolderDepthMap()
    let nextParentId = existing.parentId
    if (validated.parentId !== undefined && validated.parentId !== existing.parentId) {
      if (validated.parentId === existing.id) {
        throw new Error('分类文件夹不能设为自身的子分类。')
      }
      if (validated.parentId !== null) {
        if (!folderMap.has(validated.parentId)) {
          throw new Error('上级分类文件夹不存在。')
        }
        const descendants = new Set(this.collectDescendantIds(existing.id, folderMap))
        if (descendants.has(validated.parentId)) {
          throw new Error('不能将分类文件夹移动到其子分类下。')
        }
        const parentDepth = this.measureAncestorDepth(validated.parentId, folderMap)
        const subtreeHeight = this.measureSubtreeHeight(existing.id, folderMap)
        if (parentDepth + subtreeHeight > 4) {
          throw new Error('分类文件夹层级最多支持 4 级。')
        }
      }
      nextParentId = validated.parentId
    }

    const nextName = validated.name ?? existing.name
    const nextFacultyId = validated.facultyId ?? existing.facultyId
    const nextContext = validated.contextSummary ?? existing.contextSummary
    const nextGlossary =
      validated.glossary !== undefined ? dedupeFolderGlossary(validated.glossary) : existing.glossary
    const nextInherit =
      validated.inheritGlobalGlossary !== undefined
        ? validated.inheritGlobalGlossary
        : existing.inheritGlobalGlossary
    const now = new Date().toISOString()

    this.database
      .prepare(`
        UPDATE folders
        SET parent_id = ?, name = ?, faculty_id = ?, context_summary = ?, glossary_json = ?, inherit_global_glossary = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextParentId,
        nextName,
        nextFacultyId,
        nextContext,
        JSON.stringify(nextGlossary),
        nextInherit ? 1 : 0,
        now,
        existing.id
      )
    const updated = this.getFolder(existing.id)
    if (!updated) throw new Error('分类文件夹更新失败。')
    return updated
  }

  deleteFolder(id: string): void {
    const folderId = folderIdSchema.parse(id)
    const existing = this.getFolder(folderId)
    if (!existing) throw new Error('分类文件夹不存在或已被删除。')

    const folderMap = this.getFolderDepthMap()
    const subtreeIds = this.collectDescendantIds(folderId, folderMap)

    this.database.transaction(() => {
      if (subtreeIds.length > 0) {
        const placeholders = subtreeIds.map(() => '?').join(', ')
        this.database
          .prepare(`UPDATE documents SET folder_id = NULL WHERE folder_id IN (${placeholders})`)
          .run(...subtreeIds)
      }
      this.database.prepare('DELETE FROM folders WHERE id = ?').run(folderId)
    })()
  }

  listReaderProgress(): Record<string, number> {
    const rows = this.database
      .prepare(`
        SELECT rs.document_id, rs.page_number
        FROM reader_state rs
        JOIN active_documents d ON d.id = rs.document_id
        WHERE d.is_temporary = 0
        ORDER BY rs.updated_at DESC, rs.document_id
      `)
      .all() as Array<{
      document_id: string
      page_number: number
    }>
    const progress: Record<string, number> = {}
    for (const row of rows) {
      progress[row.document_id] = row.page_number
    }
    return progress
  }

  listAllReaderStates(): ReaderState[] {
    const rows = this.database
      .prepare(`
        SELECT rs.*
        FROM reader_state rs
        JOIN active_documents d ON d.id = rs.document_id
        WHERE d.is_temporary = 0
        ORDER BY rs.document_id
      `)
      .all() as ReaderStateRow[]
    return rows.map(row => ({
      documentId: row.document_id,
      pageNumber: row.page_number,
      scale: row.scale,
      updatedAt: row.updated_at
    }))
  }

  listAllAnnotations(): AnnotationRecord[] {
    const rows = this.database
      .prepare(`
        SELECT a.*
        FROM annotations a
        JOIN active_documents d ON d.id = a.document_id
        WHERE d.is_temporary = 0
        ORDER BY a.document_id, a.page_number ASC, a.created_at ASC
      `)
      .all() as AnnotationRow[]
    return rows.map(toAnnotationRecord)
  }

  listAllTranslationCache(): StoredTranslationCacheRow[] {
    const rows = this.database
      .prepare(`
        SELECT t.*
        FROM translation_cache t
        JOIN active_documents d ON d.id = t.document_id
        WHERE d.is_temporary = 0
        ORDER BY t.document_id, t.page_number ASC, t.block_id
      `)
      .all() as Array<TranslationCacheRow & { document_id: string; page_number: number; target_language: string }>
    return rows.map(row => ({
      documentId: row.document_id,
      pageNumber: row.page_number,
      blockId: row.block_id,
      sourceHash: row.source_hash,
      targetLanguage: row.target_language,
      providerSignature: row.provider_signature,
      translatedText: row.translated_text,
      updatedAt: row.updated_at
    }))
  }

  importAnnotationIfMissing(input: {
    id?: string
    documentId: string
    pageNumber: number
    color: AnnotationColor
    quoteText: string
    note: string
    rects: AnnotationRect[]
    sentenceIds: string[]
    additionalPages?: AnnotationPage[]
    createdAt?: string
    updatedAt?: string
  }): boolean {
    const validated = createAnnotationInputSchema.parse({
      documentId: input.documentId,
      pageNumber: input.pageNumber,
      color: input.color,
      quoteText: input.quoteText,
      note: input.note,
      rects: input.rects,
      sentenceIds: input.sentenceIds,
      additionalPages: input.additionalPages
    })
    const note = (validated.note ?? '').trim()
    const sourceId = input.id === undefined ? undefined : annotationIdSchema.parse(input.id)
    if (sourceId) {
      const existing = this.database.prepare('SELECT document_id FROM annotations WHERE id = ?').get(sourceId) as { document_id: string } | undefined
      if (existing?.document_id === validated.documentId) return false
      if (existing) throw new Error('备份批注 ID 与其他文献中的批注冲突。')
    } else {
      // 旧包不含批注 ID，按完整定位和句子身份比较，不能仅凭同页同词去重。
      const candidates = this.database.prepare(`
        SELECT * FROM annotations
        WHERE document_id = ? AND page_number = ? AND color = ? AND quote_text = ? AND note = ?
      `).all(validated.documentId, validated.pageNumber, validated.color, validated.quoteText, note) as AnnotationRow[]
      const expectedRects = JSON.stringify(validated.rects)
      const expectedSentences = JSON.stringify(validated.sentenceIds ?? [])
      const expectedPages = JSON.stringify(validated.additionalPages ?? [])
      if (candidates.some(row => row.rects_json === expectedRects && row.sentence_ids_json === expectedSentences &&
        row.additional_pages_json === expectedPages &&
        (!input.createdAt || row.created_at === input.createdAt))) return false
    }

    const now = new Date().toISOString()
    this.insertAnnotation(validated, sourceId ?? randomUUID(), input.createdAt || now, input.updatedAt || now)
    return true
  }

  searchLibrary(rawQuery: string, scope?: LibrarySearchScope): LibrarySearchHit[] {
    return searchLibrary(this.database, rawQuery, scope)
  }

  private requireIndexableDocument(id: string): StoredDocumentRecord {
    const document = this.requireDocument(id)
    if (document.isTemporary) throw new Error('请先将临时文献收入文献库，再建立原文索引。')
    return document
  }

  getOriginalIndex(documentId: string): OriginalIndexState {
    const document = this.requireIndexableDocument(documentId)
    const rows = this.database.prepare(`
      SELECT page_number, text = '' AS empty FROM original_pages WHERE document_id = ? ORDER BY page_number
    `).all(document.id) as Array<{ page_number: number; empty: number }>
    return {
      pageCount: document.pageCount,
      indexedPages: rows.map(row => row.page_number),
      emptyPages: rows.reduce((sum, row) => sum + row.empty, 0)
    }
  }

  indexOriginalPages(input: IndexOriginalPagesInput): void {
    const { documentId, pageCount, pages } = indexOriginalPagesInputSchema.parse(input)
    this.database.transaction(() => {
      const document = this.requireIndexableDocument(documentId)
      if (document.pageCount === null) this.updatePageCount(documentId, pageCount)
      else if (pageCount !== document.pageCount) throw new Error('原文索引的页数与文献不一致。')
      const write = this.database.prepare(`
        INSERT INTO original_pages (document_id, page_number, text) VALUES (?, ?, ?)
        ON CONFLICT (document_id, page_number) DO UPDATE SET text = excluded.text
        WHERE original_pages.text <> excluded.text
      `)
      for (const page of pages) {
        // 与阅读器的文内查找一致。空页也入库，续建时避免反复解析扫描页。
        write.run(documentId, page.pageNumber, page.text.replace(/\s+/gu, ' ').trim())
      }
    })()
  }

  listChatMessages(sessionKey: string): AiChatMessageRecord[] {
    const validatedKey = chatSessionKeySchema.parse(sessionKey)
    const rows = this.database
      .prepare(`
        SELECT id, session_key, role, content, quote_text, context_summary, citations_json, created_at
        FROM chat_messages
        WHERE session_key = ?
        ORDER BY created_at ASC, rowid ASC
      `)
      .all(validatedKey) as Array<{
      id: string
      session_key: string
      role: AiChatRole
      content: string
      quote_text: string
      context_summary: string
      citations_json?: string
      created_at: string
    }>
    return rows.map(row => {
      const citations = parseCitationsJson(row.citations_json)
      return {
        id: row.id,
        sessionKey: row.session_key,
        role: row.role,
        content: row.content,
        quoteText: row.quote_text,
        contextSummary: row.context_summary,
        createdAt: row.created_at,
        ...(citations.length > 0 ? { citations } : {})
      }
    })
  }

  appendChatMessage(input: {
    sessionKey: string
    role: AiChatRole
    content: string
    quoteText?: string
    contextSummary?: string
    citations?: AiMessageCitation[]
    createdAt?: string
  }): AiChatMessageRecord {
    const sessionKey = chatSessionKeySchema.parse(input.sessionKey)
    const citations = input.citations && input.citations.length > 0 ? [...input.citations] : []
    const record: AiChatMessageRecord = {
      id: randomUUID(),
      sessionKey,
      role: input.role,
      content: input.content,
      quoteText: input.quoteText ?? '',
      contextSummary: input.contextSummary ?? '',
      createdAt: input.createdAt ?? new Date().toISOString(),
      ...(citations.length > 0 ? { citations } : {})
    }
    this.database
      .prepare(`
        INSERT INTO chat_messages (id, session_key, role, content, quote_text, context_summary, citations_json, created_at)
        VALUES (@id, @sessionKey, @role, @content, @quoteText, @contextSummary, @citationsJson, @createdAt)
      `)
      .run({
        id: record.id,
        sessionKey: record.sessionKey,
        role: record.role,
        content: record.content,
        quoteText: record.quoteText,
        contextSummary: record.contextSummary,
        citationsJson: JSON.stringify(citations),
        createdAt: record.createdAt
      })
    return record
  }

  clearChatMessages(sessionKey: string): void {
    const validatedKey = chatSessionKeySchema.parse(sessionKey)
    this.database.prepare('DELETE FROM chat_messages WHERE session_key = ?').run(validatedKey)
  }

  upsertDocumentRagChunks(
    input: UpsertDocumentRagChunksInput,
    activeEmbeddingModel?: string | null
  ): DocumentRagStatus {
    const validated = upsertDocumentRagChunksInputSchema.parse(input)
    const document = this.requireDocument(validated.documentId)
    const now = new Date().toISOString()

    const listExistingPageStmt = this.database.prepare(
      'SELECT chunk_id, source_hash FROM document_rag_chunks WHERE document_id = ? AND page_number = ?'
    )
    const deleteFtsStmt = this.database.prepare(
      'DELETE FROM document_rag_fts WHERE document_id = ? AND chunk_id = ?'
    )
    const deleteChunkStmt = this.database.prepare(
      'DELETE FROM document_rag_chunks WHERE document_id = ? AND chunk_id = ?'
    )
    const deleteStaleEmbStmt = this.database.prepare(
      'DELETE FROM document_rag_embeddings WHERE document_id = ? AND chunk_id = ? AND source_hash != ?'
    )
    const upsertChunkStmt = this.database.prepare(`
      INSERT INTO document_rag_chunks (
        chunk_id, document_id, page_number, chunk_order, block_key, section_kind, section_heading,
        text, search_tokens, sentence_ids_json, rects_json, source_hash, updated_at
      )
      VALUES (
        @chunkId, @documentId, @pageNumber, @chunkOrder, @blockKey, @sectionKind, @sectionHeading,
        @text, @searchTokens, @sentenceIdsJson, @rectsJson, @sourceHash, @updatedAt
      )
      ON CONFLICT(document_id, chunk_id) DO UPDATE SET
        page_number = excluded.page_number,
        chunk_order = excluded.chunk_order,
        block_key = excluded.block_key,
        section_kind = excluded.section_kind,
        section_heading = excluded.section_heading,
        text = excluded.text,
        search_tokens = excluded.search_tokens,
        sentence_ids_json = excluded.sentence_ids_json,
        rects_json = excluded.rects_json,
        source_hash = excluded.source_hash,
        updated_at = excluded.updated_at
    `)
    const insertFtsStmt = this.database.prepare(
      'INSERT INTO document_rag_fts (chunk_id, document_id, text, search_tokens) VALUES (?, ?, ?, ?)'
    )

    this.database.transaction(() => {
      for (const pageEntry of validated.pages) {
        const existingRows = listExistingPageStmt.all(document.id, pageEntry.pageNumber) as Array<{
          chunk_id: string
          source_hash: string
        }>
        const incomingIds = new Set(pageEntry.chunks.map(c => c.chunkId))
        for (const oldRow of existingRows) {
          deleteFtsStmt.run(document.id, oldRow.chunk_id)
          if (!incomingIds.has(oldRow.chunk_id)) {
            deleteChunkStmt.run(document.id, oldRow.chunk_id)
          }
        }
        for (const chunk of pageEntry.chunks) {
          const searchTokens = buildRagSearchTokens(`${chunk.sectionHeading ?? ''} ${chunk.text}`)
          upsertChunkStmt.run({
            chunkId: chunk.chunkId,
            documentId: document.id,
            pageNumber: pageEntry.pageNumber,
            chunkOrder: chunk.chunkOrder,
            blockKey: chunk.blockKey,
            sectionKind: chunk.sectionKind,
            sectionHeading: chunk.sectionHeading ?? '',
            text: chunk.text,
            searchTokens,
            sentenceIdsJson: JSON.stringify(chunk.sentenceIds),
            rectsJson: JSON.stringify(chunk.rects),
            sourceHash: chunk.sourceHash,
            updatedAt: now
          })
          deleteStaleEmbStmt.run(document.id, chunk.chunkId, chunk.sourceHash)
          deleteFtsStmt.run(document.id, chunk.chunkId)
          insertFtsStmt.run(chunk.chunkId, document.id, chunk.text, searchTokens)
        }
      }
    })()

    return this.getDocumentRagStatus(document.id, activeEmbeddingModel)
  }

  getDocumentRagStatus(documentId: string, embeddingModel?: string | null): DocumentRagStatus {
    const document = this.requireDocument(documentId)
    const pageRows = this.database
      .prepare('SELECT DISTINCT page_number FROM document_rag_chunks WHERE document_id = ? ORDER BY page_number ASC')
      .all(document.id) as Array<{ page_number: number }>
    const countRow = this.database
      .prepare('SELECT COUNT(*) AS count FROM document_rag_chunks WHERE document_id = ?')
      .get(document.id) as { count: number }
    const model = embeddingModel?.trim() || null
    let embeddedChunkCount = 0
    if (model) {
      const embRow = this.database
        .prepare(
          'SELECT COUNT(*) AS count FROM document_rag_embeddings WHERE document_id = ? AND embedding_model = ?'
        )
        .get(document.id, model) as { count: number }
      embeddedChunkCount = embRow.count
    }
    return {
      documentId: document.id,
      indexedPages: pageRows.map(r => r.page_number),
      chunkCount: countRow.count,
      embeddingModel: model,
      embeddedChunkCount
    }
  }

  listDocumentRagChunks(documentId: string): StoredRagChunk[] {
    const document = this.requireDocument(documentId)
    const rows = this.database
      .prepare(`
        SELECT chunk_id, document_id, page_number, chunk_order, block_key, section_kind, section_heading,
               text, search_tokens, sentence_ids_json, rects_json, source_hash, updated_at
        FROM document_rag_chunks
        WHERE document_id = ?
        ORDER BY page_number ASC, chunk_order ASC
      `)
      .all(document.id) as RagChunkRow[]
    return rows.map(toStoredRagChunk)
  }

  searchDocumentRagFts(
    documentId: string,
    ftsQuery: string,
    limit = 30
  ): Array<{ chunkId: string; bm25Score: number }> {
    const id = documentIdSchema.parse(documentId)
    if (!ftsQuery.trim()) return []
    try {
      const rows = this.database
        .prepare(`
          SELECT chunk_id, bm25(document_rag_fts) AS score
          FROM document_rag_fts
          WHERE document_id = ? AND document_rag_fts MATCH ?
          ORDER BY score ASC
          LIMIT ?
        `)
        .all(id, ftsQuery, Math.max(1, Math.min(100, Math.trunc(limit)))) as Array<{
        chunk_id: string
        score: number
      }>
      return rows.map(r => ({ chunkId: r.chunk_id, bm25Score: r.score }))
    } catch {
      return []
    }
  }

  listDocumentRagEmbeddings(
    documentId: string,
    embeddingModel: string
  ): Map<string, { sourceHash: string; vector: number[] }> {
    const id = documentIdSchema.parse(documentId)
    const model = embeddingModel.trim()
    if (!model) return new Map()
    const rows = this.database
      .prepare(`
        SELECT chunk_id, source_hash, vector_json
        FROM document_rag_embeddings
        WHERE document_id = ? AND embedding_model = ?
      `)
      .all(id, model) as Array<{ chunk_id: string; source_hash: string; vector_json: string }>
    const map = new Map<string, { sourceHash: string; vector: number[] }>()
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.vector_json) as unknown
        if (Array.isArray(parsed) && parsed.every(v => typeof v === 'number' && Number.isFinite(v))) {
          map.set(row.chunk_id, { sourceHash: row.source_hash, vector: parsed })
        }
      } catch {
        // ignore corrupted vector json
      }
    }
    return map
  }

  upsertDocumentRagEmbeddings(
    documentId: string,
    embeddingModel: string,
    items: ReadonlyArray<{ chunkId: string; sourceHash: string; vector: number[] }>
  ): void {
    const model = embeddingModel.trim()
    if (!model || items.length === 0) return
    const document = this.requireDocument(documentId)
    const now = new Date().toISOString()
    const stmt = this.database.prepare(`
      INSERT INTO document_rag_embeddings (
        chunk_id, document_id, embedding_model, source_hash, vector_json, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_id, chunk_id, embedding_model) DO UPDATE SET
        source_hash = excluded.source_hash,
        vector_json = excluded.vector_json,
        updated_at = excluded.updated_at
    `)
    const existsStmt = this.database.prepare(
      'SELECT 1 FROM document_rag_chunks WHERE document_id = ? AND chunk_id = ?'
    )
    this.database.transaction(() => {
      for (const item of items) {
        if (!existsStmt.get(document.id, item.chunkId)) continue
        stmt.run(item.chunkId, document.id, model, item.sourceHash, JSON.stringify(item.vector), now)
      }
    })()
  }

  deleteDocumentRagIndex(documentId: string): void {
    const document = this.requireDocument(documentId)
    this.database.transaction(() => {
      this.database.prepare('DELETE FROM document_rag_fts WHERE document_id = ?').run(document.id)
      this.database.prepare('DELETE FROM document_rag_embeddings WHERE document_id = ?').run(document.id)
      this.database.prepare('DELETE FROM document_rag_chunks WHERE document_id = ?').run(document.id)
    })()
  }

  /** 清空文献、分类文件夹、批注、译文缓存、RAG 索引、AI 对话与阅读状态，保留 app_settings 中的翻译服务与科研配置。 */
  resetLibrary(): ResetLibraryResult {
    const tx = this.database.transaction((): ResetLibraryResult => {
      const docCountRow = this.database
        .prepare('SELECT COUNT(*) AS count FROM documents WHERE is_temporary = 0')
        .get() as { count: number }
      const folderCountRow = this.database.prepare('SELECT COUNT(*) AS count FROM folders').get() as { count: number }
      this.database.prepare('DELETE FROM research_books').run()
      this.database.prepare('DELETE FROM annotations').run()
      this.database.prepare('DELETE FROM translation_cache').run()
      this.database.prepare('DELETE FROM document_rag_fts').run()
      this.database.prepare('DELETE FROM document_rag_embeddings').run()
      this.database.prepare('DELETE FROM document_rag_chunks').run()
      this.database.prepare('DELETE FROM reader_state').run()
      this.database.prepare('DELETE FROM chat_messages').run()
      this.database.prepare('DELETE FROM documents').run()
      this.database.prepare('DELETE FROM folders').run()
      this.database.prepare('DELETE FROM app_settings WHERE key LIKE ?').run(`${DOC_SUMMARY_SETTING_PREFIX}%`)
      this.deleteSetting(QUICK_TRANSLATE_CACHE_KEY)
      return {
        deletedDocuments: docCountRow.count,
        deletedFolders: folderCountRow.count
      }
    })
    return tx()
  }

  /** 将 WAL 日志截断并切回 DELETE 模式，便于旧库文件安全更名为 foliopair.sqlite。 */
  foldWalForRename(): void {
    if (!this.database.open || this.database.memory || this.database.readonly) return
    const [result] = this.database.pragma('wal_checkpoint(TRUNCATE)') as Array<{
      busy: number
      log: number
      checkpointed: number
    }>
    if (result && (result.busy !== 0 || result.log !== result.checkpointed)) {
      throw new Error('文献数据库尚有待提交的数据。')
    }
    this.database.pragma('journal_mode = DELETE')
  }

  close(): void {
    if (!this.database.open) return
    try {
      if (!this.database.memory && !this.database.readonly) {
        this.database.pragma('wal_checkpoint(TRUNCATE)')
      }
    } catch {
      // 忽略关闭前 checkpoint 异常，仍确保关闭数据库句柄
    }
    this.database.close()
  }
}
