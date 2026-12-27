import { DATABASE_VERSION } from '../../src/main/services/database/migrations'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackupService } from '../../src/main/services/backup-service'
import { DOC_SUMMARY_SETTING_PREFIX, LibraryDatabase } from '../../src/main/services/database'
import { DocumentService, MAX_PDF_BYTES, PdfStreamHeaderError } from '../../src/main/services/document-service'
import { LiteratureSearchService } from '../../src/main/services/literature-search-service'
import { extractProtocolUrlFromArgv, parseFoliopairProtocolUrl } from '../../src/main/services/protocol-handler'
import {
  clampWebTabBounds,
  pruneWebFetchSession,
  rewriteHeadersToAttachment,
  shouldForcePdfAttachment,
  type WebFetchSessionLike
} from '../../src/main/services/web-fetch-window'
import {
  derivePendingItemTitle,
  findMatchingPendingWebImport,
  loadPersistedPendingWebImports,
  savePersistedPendingWebImports,
  type PendingWebImportItem
} from '../../src/renderer/src/features/library/pending-web-imports'
import {
  extractHtmlPaperMetadata,
  rewriteKnownAcademicPdfUrl,
  WebPdfService
} from '../../src/main/services/web-pdf-service'
import { buildFoliopairBookmarklet } from '../../src/shared/web-pdf'

let workDir: string
let libraryDir: string
let tempLibraryDir: string
let dbPath: string
let db: LibraryDatabase
let documents: DocumentService

function makeSyntheticPdf(marker: string): Buffer {
  // 合成素材：最小有效 PDF 字节流，仅供单元测试使用
  return Buffer.from(
    `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n% ${marker}\n%%EOF`,
    'utf8'
  )
}

function toChunkedStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close()
        return
      }
      controller.enqueue(chunks[index++])
    }
  })
}

beforeEach(async () => {
  const parent = join(process.cwd(), 'test-results')
  await mkdir(parent, { recursive: true })
  workDir = await mkdtemp(join(parent, 'web-pdf-temp-'))
  libraryDir = join(workDir, 'library')
  tempLibraryDir = join(workDir, 'temp-library')
  dbPath = join(workDir, 'foliopair.sqlite')
  db = new LibraryDatabase(dbPath)
  documents = new DocumentService(db, libraryDir, async () => 2, tempLibraryDir)
})

afterEach(async () => {
  db?.close()
  await rm(workDir, { recursive: true, force: true })
})

describe('网页 PDF 直开、临时阅览与流式写入隔离（合成素材）', () => {
  it('从 v7 迁移至 v8 并确保临时文档对正式库、搜索与一键备份完全不可见', async () => {
    db.close()
    const legacyDbPath = join(workDir, 'legacy-v7.sqlite')
    const legacy = new Database(legacyDbPath)
    const formalId = randomUUID()
    legacy.exec(`
      CREATE TABLE documents (
        id TEXT PRIMARY KEY NOT NULL,
        sha256 TEXT NOT NULL UNIQUE,
        original_filename TEXT NOT NULL,
        display_title TEXT NOT NULL,
        stored_filename TEXT NOT NULL UNIQUE,
        byte_size INTEGER NOT NULL,
        page_count INTEGER,
        imported_at TEXT NOT NULL,
        starred INTEGER NOT NULL DEFAULT 0,
        tags_json TEXT NOT NULL DEFAULT '[]',
        folder_id TEXT,
        reading_status TEXT NOT NULL DEFAULT 'unread'
      );
      CREATE TABLE folders (
        id TEXT PRIMARY KEY NOT NULL, parent_id TEXT, name TEXT NOT NULL,
        faculty_id TEXT NOT NULL DEFAULT '', context_summary TEXT NOT NULL DEFAULT '',
        glossary_json TEXT NOT NULL DEFAULT '[]', inherit_global_glossary INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE reader_state (
        document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL, scale REAL NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE translation_cache (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL, block_id TEXT NOT NULL, source_hash TEXT NOT NULL,
        target_language TEXT NOT NULL, provider_signature TEXT NOT NULL, translated_text TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (document_id, page_number, block_id, target_language)
      );
      CREATE TABLE annotations (
        id TEXT PRIMARY KEY NOT NULL, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL, color TEXT NOT NULL, quote_text TEXT NOT NULL, note TEXT NOT NULL,
        rects_json TEXT NOT NULL, sentence_ids_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE app_settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY NOT NULL, session_key TEXT NOT NULL, role TEXT NOT NULL,
        content TEXT NOT NULL, quote_text TEXT NOT NULL DEFAULT '', context_summary TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      INSERT INTO documents (id, sha256, original_filename, display_title, stored_filename, byte_size, page_count, imported_at)
      VALUES ('${formalId}', '${'a'.repeat(64)}', 'formal.pdf', 'Formal Paper V7', '${formalId}.pdf', 1024, 4, '2026-11-20T00:00:00.000Z');
      PRAGMA user_version = 7;
    `)
    legacy.close()

    const v8Db = new LibraryDatabase(legacyDbPath)
    const v8Lib = join(workDir, 'v8-lib')
    const v8Temp = join(workDir, 'v8-temp')
    const v8Docs = new DocumentService(v8Db, v8Lib, async () => 3, v8Temp)
    try {
      const inspect = new Database(legacyDbPath, { readonly: true })
      try {
        expect(inspect.pragma('user_version', { simple: true })).toBe(DATABASE_VERSION)
      } finally {
        inspect.close()
      }

      // 为迁移后的正式论文写入磁盘副本以便备份测试校验
      const formalBytes = makeSyntheticPdf('formal-backup-check')
      const formalImported = await v8Docs.importBuffer('formal-real.pdf', formalBytes)

      const tempBytes = makeSyntheticPdf('temp-hidden-marker')
      const tempResult = await v8Docs.importStream({
        originalFilename: 'temp-preview.pdf',
        stream: toChunkedStream([tempBytes.subarray(0, 12), tempBytes.subarray(12)]),
        temporary: true,
        sourceUrl: 'https://arxiv.org/abs/2501.00001',
        title: 'Temporary Unique Keyword Delta999'
      })
      expect(tempResult.status).toBe('imported')
      expect(tempResult.document.isTemporary).toBe(true)
      expect(tempResult.document.sourceUrl).toBe('https://arxiv.org/abs/2501.00001')

      v8Db.saveReaderState({
        documentId: tempResult.document.id,
        pageNumber: 2,
        scale: 1.5,
        updatedAt: new Date().toISOString()
      })
      v8Db.upsertPageTranslations(tempResult.document.id, 1, 'zh-CN', 'sig', [
        { blockId: 'b1', sourceHash: '0123456789abcdef', translatedText: '临时译文独特检索词Delta999' }
      ])
      v8Db.createAnnotation({
        documentId: tempResult.document.id,
        pageNumber: 1,
        color: 'yellow',
        quoteText: 'TempQuoteDelta999',
        note: 'TempNoteDelta999',
        rects: [{ x: 10, y: 20, width: 30, height: 10 }]
      })

      // 正式库列表不包含任何临时文档，且正式文档不附带 isTemporary 污染既有断言
      const publicDocs = v8Db.listDocuments()
      expect(publicDocs.some(d => d.id === tempResult.document.id)).toBe(false)
      const formalEntry = publicDocs.find(d => d.id === formalImported.document.id)!
      expect('isTemporary' in formalEntry).toBe(false)

      expect(v8Db.listStoredDocuments().some(d => d.id === tempResult.document.id)).toBe(false)
      expect(v8Db.listStoredFilenames().has(`${tempResult.document.id}.pdf`)).toBe(false)
      expect(v8Db.listTemporaryDocuments().map(d => d.id)).toEqual([tempResult.document.id])

      // 全文检索、进度与一键备份均排除临时文档
      expect(v8Db.searchLibrary('Delta999')).toEqual([])
      expect(v8Db.listReaderProgress()[tempResult.document.id]).toBeUndefined()
      expect(v8Db.listAllReaderStates().some(s => s.documentId === tempResult.document.id)).toBe(false)
      expect(v8Db.listAllAnnotations().some(a => a.documentId === tempResult.document.id)).toBe(false)
      expect(v8Db.listAllTranslationCache().some(t => t.documentId === tempResult.document.id)).toBe(false)

      // 删掉占位 fake row 只留真正落盘的 formalImported 测试 BackupService
      v8Db.deleteDocument(formalId)
      const backup = new BackupService(v8Db, v8Docs)
      const archive = await backup.exportBackupArchive()
      expect(archive.documentCount).toBe(1)
      expect(archive.annotationCount).toBe(0)
      expect(archive.translationCount).toBe(0)
    } finally {
      v8Db.close()
    }
  })

  it('DocumentService.importStream 分块写入临时文件并流式算 SHA-256；非法头或超 100 MiB 立刻中止并清残余', async () => {
    const pdf = makeSyntheticPdf('chunked-stream-sha')
    const expectedHash = createHash('sha256').update(pdf).digest('hex')
    const chunks = [pdf.subarray(0, 5), pdf.subarray(5, 19), pdf.subarray(19, 45), pdf.subarray(45)]

    const imported = await documents.importStream({
      originalFilename: 'streamed.pdf',
      stream: toChunkedStream(chunks),
      temporary: true,
      sourceUrl: 'https://openreview.net/forum?id=syn123'
    })
    expect(imported.status).toBe('imported')
    expect(db.getDocument(imported.document.id)?.sha256).toBe(expectedHash)
    expect(existsSync(join(tempLibraryDir, `${imported.document.id}.pdf`))).toBe(true)
    expect(existsSync(join(libraryDir, `${imported.document.id}.pdf`))).toBe(false)
    expect(Buffer.from(await documents.readPdfBytes(imported.document.id))).toEqual(pdf)

    // 非法 PDF 头（模拟网页登录响应）在首 8 字节后立即取消未关闭的流并删除 .tmp
    let nonPdfCanceled = false
    let nonPdfPulls = 0
    const badStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        nonPdfPulls += 1
        controller.enqueue(Buffer.from('<html><head><title>Login</title></head></html>'))
      },
      cancel() {
        nonPdfCanceled = true
      }
    })
    await expect(
      documents.importStream({
        originalFilename: 'login.pdf',
        stream: badStream,
        temporary: true
      })
    ).rejects.toBeInstanceOf(PdfStreamHeaderError)
    expect(nonPdfCanceled).toBe(true)
    expect(nonPdfPulls).toBeLessThanOrEqual(2)
    const tempEntriesAfterBad = await readdir(tempLibraryDir)
    expect(tempEntriesAfterBad.some(name => name.endsWith('.tmp'))).toBe(false)

    // 声明超 100 MiB 与实际流式超 100 MiB 均中止并清残余
    await expect(
      documents.importStream({
        originalFilename: 'declared-huge.pdf',
        stream: toChunkedStream([makeSyntheticPdf('wont-read')]),
        expectedContentLength: MAX_PDF_BYTES + 1,
        temporary: true
      })
    ).rejects.toThrow('100 MiB')

    let oversizeCanceled = false
    let emittedChunks = 0
    const reusableBlock = Buffer.alloc(16 * 1024 * 1024)
    const oversizeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emittedChunks === 0) {
          emittedChunks += 1
          controller.enqueue(Buffer.from('%PDF-1.4\n'))
          return
        }
        emittedChunks += 1
        controller.enqueue(reusableBlock)
      },
      cancel() {
        oversizeCanceled = true
      }
    })
    await expect(
      documents.importStream({
        originalFilename: 'stream-oversize.pdf',
        stream: oversizeStream,
        temporary: true
      })
    ).rejects.toThrow('100 MiB')
    expect(oversizeCanceled).toBe(true)
    const tempEntriesAfterHuge = await readdir(tempLibraryDir)
    expect(tempEntriesAfterHuge.some(name => name.endsWith('.tmp'))).toBe(false)
  })

  it('去重、原地转正（保留 ID/译文/批注/对话）与退出清空生命周期完整生效', async () => {
    const folder = db.createFolder({ name: 'Systems' })
    const formalPdf = makeSyntheticPdf('already-formal')
    const formal = await documents.importBuffer('formal.pdf', formalPdf)

    // 正式库已有相同 SHA-256：临时打开直接复用正式副本，不写 temp-library
    const dupFormalAsTemp = await documents.importStream({
      originalFilename: 'same-formal.pdf',
      stream: toChunkedStream([formalPdf]),
      temporary: true
    })
    expect(dupFormalAsTemp.status).toBe('existing')
    expect(dupFormalAsTemp.document.id).toBe(formal.document.id)
    expect(db.listTemporaryDocuments()).toEqual([])

    // 导入临时文档并积累阅读状态、译文、批注与 AI 对话
    const tempPdf = makeSyntheticPdf('promote-me-paper')
    const temp = await documents.importStream({
      originalFilename: 'trial.pdf',
      stream: toChunkedStream([tempPdf]),
      temporary: true,
      title: 'Trial Title'
    })
    await new Promise(resolve => setTimeout(resolve, 15))
    const touched = await documents.importStream({
      originalFilename: 'trial.pdf',
      stream: toChunkedStream([tempPdf]),
      temporary: true
    })
    expect(touched.status).toBe('existing')
    expect(touched.document.id).toBe(temp.document.id)
    expect(db.listTemporaryDocuments()).toHaveLength(1)

    db.saveReaderState({
      documentId: temp.document.id,
      pageNumber: 2,
      scale: 1.4,
      updatedAt: new Date().toISOString()
    })
    db.upsertPageTranslations(temp.document.id, 1, 'zh-CN', 'sig', [
      { blockId: 'b1', sourceHash: '0123456789abcdef', translatedText: '试读时已翻译的段落' }
    ])
    db.createAnnotation({
      documentId: temp.document.id,
      pageNumber: 1,
      color: 'green',
      quoteText: 'Promoted quote',
      note: 'Keep this note',
      rects: [{ x: 12, y: 18, width: 40, height: 12 }]
    })
    db.appendChatMessage({
      sessionKey: `doc:${temp.document.id}`,
      role: 'user',
      content: '论文核心结论是什么？'
    })

    // 转正入库：移动文件至 library/，完整保留 ID 和已有学习数据
    const promoted = await documents.promoteTemporaryDocument(temp.document.id, {
      displayTitle: 'Promoted Systems Paper',
      folderId: folder.id,
      tags: ['RDMA', 'Locking']
    })
    await expect(documents.deleteDocument(temp.document.id, true)).rejects.toThrow('已保留副本')
    expect(promoted.id).toBe(temp.document.id)
    expect(promoted.displayTitle).toBe('Promoted Systems Paper')
    expect(promoted.folderId).toBe(folder.id)
    expect(promoted.tags).toEqual(['RDMA', 'Locking'])
    expect('isTemporary' in promoted).toBe(false)
    expect(existsSync(join(tempLibraryDir, `${promoted.id}.pdf`))).toBe(false)
    expect(existsSync(join(libraryDir, `${promoted.id}.pdf`))).toBe(true)
    expect(db.listTemporaryDocuments()).toEqual([])
    expect(db.getReaderState(promoted.id)?.pageNumber).toBe(2)
    expect(db.getPageTranslations(promoted.id, 1, 'zh-CN')).toHaveLength(1)
    expect(db.listAnnotations(promoted.id)).toHaveLength(1)
    expect(db.listChatMessages(`doc:${promoted.id}`)).toHaveLength(1)
    expect(await readFile(join(libraryDir, `${promoted.id}.pdf`))).toEqual(tempPdf)

    // 再导入另一个临时文档并写入对话/摘要/残余 .part，验证退出同步清理彻底删除
    const activePart = join(tempLibraryDir, `.webfetch-${randomUUID()}.part`)
    await writeFile(activePart, 'synthetic in-flight download')
    const removed: string[] = []
    expect(await documents.cleanupTemporaryDocuments(id => removed.push(id))).toBe(0)
    expect(removed).toEqual([])
    const disposable = await documents.importStream({
      originalFilename: 'synthetic-removed.pdf',
      stream: toChunkedStream([makeSyntheticPdf('removed-only')]),
      temporary: true
    })
    expect(await documents.cleanupTemporaryDocuments(id => removed.push(id))).toBe(1)
    expect(removed).toEqual([disposable.document.id])
    expect(existsSync(activePart)).toBe(true)

    const tempPdf2 = makeSyntheticPdf('ephemeral-exit-cleanup')
    const temp2 = await documents.importStream({
      originalFilename: 'throwaway.pdf',
      stream: toChunkedStream([tempPdf2]),
      temporary: true
    })
    db.setSetting(`${DOC_SUMMARY_SETTING_PREFIX}${temp2.document.id}`, 'temp summary')
    db.appendChatMessage({ sessionKey: `doc:${temp2.document.id}`, role: 'user', content: 'bye' })
    db.upsertDocumentRagChunks({
      documentId: temp2.document.id,
      pages: [
        {
          pageNumber: 1,
          chunks: [
            {
              chunkId: 'p1:blk-temp:0',
              pageNumber: 1,
              chunkOrder: 0,
              blockKey: 'blk-temp',
              sectionKind: 'paragraph',
              text: 'Temporary document indexed passage for cleanup check.',
              sentenceIds: ['p1-s001'],
              rects: [{ x: 40, y: 700, width: 220, height: 14 }],
              sourceHash: '0123456789abcdef'
            }
          ]
        }
      ]
    })
    const orphanPart = join(tempLibraryDir, `.webfetch-${randomUUID()}.part`)
    await writeFile(orphanPart, 'partial')

    const cleanedCount = documents.cleanupTemporaryDocumentsSync()
    expect(cleanedCount).toBe(1)
    expect(db.listTemporaryDocuments()).toEqual([])
    expect(db.getDocument(temp2.document.id)).toBeNull()
    expect(db.getSetting(`${DOC_SUMMARY_SETTING_PREFIX}${temp2.document.id}`)).toBeNull()
    expect(db.listChatMessages(`doc:${temp2.document.id}`)).toEqual([])
    expect(db.searchDocumentRagFts(temp2.document.id, '"cleanup"')).toEqual([])
    expect(() => db.verifyIntegrity()).not.toThrow()
    expect(existsSync(join(tempLibraryDir, `${temp2.document.id}.pdf`))).toBe(false)
    expect(existsSync(orphanPart)).toBe(false)
    expect(db.getDocument(promoted.id)).not.toBeNull()
  })

  it('LiteratureSearchService.importPaperPdf 支持 temporary 流式临时阅览并可随后转正', async () => {
    const pdf = makeSyntheticPdf('literature-search-temp-vs-formal')
    const searchSvc = new LiteratureSearchService({
      database: db,
      documents,
      fetchImpl: async () =>
        new Response(toChunkedStream([pdf.subarray(0, 10), pdf.subarray(10)]), {
          status: 200,
          headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) }
        })
    })

    const preview = await searchSvc.importPaperPdf({
      pdfUrl: 'https://arxiv.org/pdf/2501.00099.pdf',
      title: 'DecLock Preview',
      temporary: true,
      tags: ['RDMA']
    })
    expect(preview.status).toBe('imported')
    expect(preview.document.isTemporary).toBe(true)
    expect(db.listTemporaryDocuments()).toHaveLength(1)
    expect(db.listDocuments()).toEqual([])

    const directImport = await searchSvc.importPaperPdf({
      pdfUrl: 'https://arxiv.org/pdf/2501.00099.pdf',
      title: 'DecLock Official',
      temporary: false,
      tags: ['RDMA', 'Locks']
    })
    expect(directImport.status).toBe('imported')
    expect(directImport.document.id).toBe(preview.document.id)
    expect('isTemporary' in directImport.document).toBe(false)
    expect(db.listTemporaryDocuments()).toEqual([])
    expect(db.listDocuments()).toHaveLength(1)
  })

  it('WebPdfService 覆盖 URL 归一化、HTML meta 提取、DOI 解析、SSRF 防护与撞付费墙识别', async () => {
    expect(rewriteKnownAcademicPdfUrl('https://arxiv.org/abs/2501.00099v2')).toEqual({
      pdfUrl: 'https://arxiv.org/pdf/2501.00099v2.pdf',
      landingUrl: 'https://arxiv.org/abs/2501.00099v2'
    })
    expect(rewriteKnownAcademicPdfUrl('https://openreview.net/forum?id=abcXYZ')).toEqual({
      pdfUrl: 'https://openreview.net/pdf?id=abcXYZ',
      landingUrl: 'https://openreview.net/forum?id=abcXYZ'
    })
    expect(rewriteKnownAcademicPdfUrl('https://aclanthology.org/2024.acl-long.1/')).toEqual({
      pdfUrl: 'https://aclanthology.org/2024.acl-long.1.pdf',
      landingUrl: 'https://aclanthology.org/2024.acl-long.1/'
    })

    const extractedMeta = extractHtmlPaperMetadata(
      `<html><head>
        <meta name="citation_title" content="Scalable &amp; Fair Locking">
        <meta name="citation_pdf_url" content="/articles/download/42.pdf?token=a&amp;b=1">
      </head></html>`,
      'https://vldb.org/pvldb/vol19/p1.html'
    )
    expect(extractedMeta).toEqual({
      pdfUrl: 'https://vldb.org/articles/download/42.pdf?token=a&b=1',
      title: 'Scalable & Fair Locking'
    })

    const altLinkMeta = extractHtmlPaperMetadata(
      '<html><head><title>Alt Paper</title><link rel="alternate" type="application/pdf" href="paper.pdf"></head></html>',
      'https://proceedings.example.org/2026/view'
    )
    expect(altLinkMeta).toEqual({
      pdfUrl: 'https://proceedings.example.org/2026/paper.pdf',
      title: 'Alt Paper'
    })

    const pdfHtml = makeSyntheticPdf('from-meta-html')
    const pdfDoi = makeSyntheticPdf('from-openalex-doi')
    const fetchedUrls: string[] = []
    const svc = new WebPdfService({
      documents,
      fetchImpl: async input => {
        const url = String(input)
        fetchedUrls.push(url)
        if (url === 'https://arxiv.org/pdf/2501.00002.pdf') {
          return new Response(toChunkedStream([pdfHtml.subarray(0, 9), pdfHtml.subarray(9)]), {
            status: 200,
            headers: { 'content-type': 'application/pdf' }
          })
        }
        if (url === 'https://venue.example.org/paper/1') {
          return new Response(
            '<html><head><meta name="citation_title" content="HTML Landing Paper"><meta name="citation_pdf_url" content="https://venue.example.org/paper/1.pdf"></head></html>',
            { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
          )
        }
        if (url === 'https://venue.example.org/paper/1.pdf') {
          return new Response(toChunkedStream([makeSyntheticPdf('venue-pdf-ok')]), {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' }
          })
        }
        if (url.startsWith('https://api.openalex.org/works/https://doi.org/')) {
          return new Response(
            JSON.stringify({
              title: 'OA DOI Paper',
              best_oa_location: { pdf_url: 'https://oa-host.example.org/doi-paper.pdf' }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url === 'https://oa-host.example.org/doi-paper.pdf') {
          return new Response(toChunkedStream([pdfDoi]), {
            status: 200,
            headers: { 'content-type': 'application/pdf' }
          })
        }
        if (url === 'https://ieeexplore.example.org/document/999999') {
          return new Response('<html><title>Sign In</title><body>Institution login</body></html>', {
            status: 403,
            headers: { 'content-type': 'text/html' }
          })
        }
        if (url === 'https://redirect-ssrf.example.org/start') {
          return new Response(null, {
            status: 302,
            headers: { Location: 'http://127.0.0.1/internal.pdf' }
          })
        }
        return new Response('not found', { status: 404 })
      }
    })

    // 1) arXiv abs -> pdf 流式直开
    const r1 = await svc.openFromUrl({ url: 'https://arxiv.org/abs/2501.00002', temporary: true })
    expect(r1.status).toBe('imported')
    if (r1.status === 'requires-web-login') throw new Error('expected imported')
    expect(r1.resolvedPdfUrl).toBe('https://arxiv.org/pdf/2501.00002.pdf')
    expect(r1.document.isTemporary).toBe(true)

    // 2) HTML 详情页抽取 citation_pdf_url 并追踪抓包
    const r2 = await svc.openFromUrl({ url: 'https://venue.example.org/paper/1', temporary: true })
    expect(r2.status).toBe('imported')
    if (r2.status === 'requires-web-login') throw new Error('expected imported')
    expect(r2.document.displayTitle).toBe('HTML Landing Paper')

    // 3) DOI 解析 OA PDF
    const r3 = await svc.openFromUrl({ url: '10.1145/3600000.3600001', temporary: true })
    expect(r3.status).toBe('imported')
    if (r3.status === 'requires-web-login') throw new Error('expected imported')
    expect(r3.document.displayTitle).toBe('OA DOI Paper')

    // 4) 付费墙 HTTP 403 回退 triggers requires-web-login
    const r4 = await svc.openFromUrl({ url: 'https://ieeexplore.example.org/document/999999', temporary: true })
    expect(r4.status).toBe('requires-web-login')
    if (r4.status !== 'requires-web-login') throw new Error('expected login prompt')
    expect(r4.landingUrl).toBe('https://ieeexplore.example.org/document/999999')

    // 5) SSRF / 内网重定向拦截
    await expect(svc.openFromUrl({ url: 'https://192.168.1.5/a.pdf' })).rejects.toThrow('拒绝访问本机、内网或保留地址')
    await expect(svc.openFromUrl({ url: 'https://redirect-ssrf.example.org/start' })).rejects.toThrow(
      '仅支持访问 HTTPS 安全学术链接'
    )
    expect(fetchedUrls).not.toContain('http://127.0.0.1/internal.pdf')
  })

  it('foliopair:// 协议解析、Bookmarklet 生成与隔离窗口分区缓存清理策略', async () => {
    expect(
      parseFoliopairProtocolUrl(
        'foliopair://open?url=https%3A%2F%2Farxiv.org%2Fabs%2F2501.00099&title=DecLock%20Paper'
      )
    ).toEqual({
      url: 'https://arxiv.org/abs/2501.00099',
      title: 'DecLock Paper',
      temporary: true
    })
    expect(
      parseFoliopairProtocolUrl(
        'foliopair://open?url=https%3A%2F%2Farxiv.org%2Fabs%2F2501.00099&mode=library'
      )
    ).toEqual({
      url: 'https://arxiv.org/abs/2501.00099',
      temporary: false
    })
    expect(parseFoliopairProtocolUrl('foliopair://open?url=file:///etc/passwd')).toBeNull()
    expect(parseFoliopairProtocolUrl('foliopair://open?url=http://127.0.0.1/a.pdf')).toBeNull()
    expect(parseFoliopairProtocolUrl('foliopair://exec?url=https://arxiv.org/abs/2501.00099')).toBeNull()

    expect(
      extractProtocolUrlFromArgv([
        'Foliopair.exe',
        '--flag',
        'foliopair://open?url=https%3A%2F%2Fopenreview.net%2Fforum%3Fid%3Dxyz'
      ])
    ).toEqual({
      url: 'https://openreview.net/forum?id=xyz',
      temporary: true
    })

    const bookmarklet = buildFoliopairBookmarklet()
    expect(bookmarklet.startsWith('javascript:')).toBe(true)
    expect(bookmarklet).toContain('citation_pdf_url')
    expect(bookmarklet).toContain('foliopair://open?url=')

    // 模拟 Session 存储清理：keepCookies=true 只删缓存不删 cookies；keepCookies=false 全清
    const makeMockSession = () => {
      const clearCache = vi.fn<WebFetchSessionLike['clearCache']>(async () => {})
      const clearCodeCaches = vi.fn<WebFetchSessionLike['clearCodeCaches']>(async () => {})
      const clearStorageData = vi.fn<WebFetchSessionLike['clearStorageData']>(async () => {})
      const clearAuthCache = vi.fn<WebFetchSessionLike['clearAuthCache']>(async () => {})
      return { clearCache, clearCodeCaches, clearStorageData, clearAuthCache }
    }

    const sesKeep = makeMockSession()
    await pruneWebFetchSession(sesKeep satisfies WebFetchSessionLike, true)
    expect(sesKeep.clearCache).toHaveBeenCalledTimes(1)
    expect(sesKeep.clearCodeCaches).toHaveBeenCalledTimes(1)
    expect(sesKeep.clearStorageData).toHaveBeenCalledTimes(1)
    const keptStorages = sesKeep.clearStorageData.mock.calls[0]?.[0]?.storages ?? []
    expect(keptStorages).not.toContain('cookies')
    expect(sesKeep.clearAuthCache).not.toHaveBeenCalled()

    const sesPurge = makeMockSession()
    await pruneWebFetchSession(sesPurge satisfies WebFetchSessionLike, false)
    expect(sesPurge.clearCache).toHaveBeenCalledTimes(1)
    expect(sesPurge.clearCodeCaches).toHaveBeenCalledTimes(1)
    expect(sesPurge.clearStorageData).toHaveBeenCalledTimes(2)
    expect(sesPurge.clearStorageData.mock.calls[1]?.[0]?.storages).toEqual(['cookies'])
    expect(sesPurge.clearAuthCache).toHaveBeenCalledTimes(1)

    // inline application/pdf 响应拦截改写为 attachment
    expect(
      shouldForcePdfAttachment({
        resourceType: 'subFrame',
        statusCode: 200,
        responseHeaders: { 'Content-Type': ['application/pdf'] }
      })
    ).toBe(true)
    expect(
      shouldForcePdfAttachment({
        resourceType: 'script',
        statusCode: 200,
        responseHeaders: { 'Content-Type': ['application/pdf'] }
      })
    ).toBe(false)
    expect(
      rewriteHeadersToAttachment({
        'Content-Type': ['application/pdf'],
        'Content-Disposition': ['inline; filename="ieee-paper.pdf"']
      })
    ).toEqual({
      'Content-Type': ['application/pdf'],
      'content-disposition': ['attachment; filename="ieee-paper.pdf"']
    })
  })

  it('WebPdfService.openFromUrl 在主候选触发 403 时自动回退到 OpenAlex locations 开放仓储镜像并成功入库 (合成素材)', async () => {
    const mirrorPdf = makeSyntheticPdf('openalex-secondary-mirror')
    const seenUrls: string[] = []
    const svc = new WebPdfService({
      documents,
      fetchImpl: async input => {
        const url = String(input)
        seenUrls.push(url)
        if (url === 'https://api.openalex.org/works/https://doi.org/10.1145/999.888') {
          return new Response(
            JSON.stringify({
              title: 'Mirror Fallback Paper',
              best_oa_location: {
                pdf_url: 'https://dl.acm.org/doi/pdf/10.1145/999.888',
                source: { type: 'conference' }
              },
              locations: [
                {
                  pdf_url: 'https://dl.acm.org/doi/pdf/10.1145/999.888',
                  source: { type: 'conference' }
                },
                {
                  pdf_url: 'https://custom-mirror.example.org/files/paper.pdf',
                  source: { type: 'journal' }
                }
              ]
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url === 'https://custom-mirror.example.org/files/paper.pdf') {
          return new Response('forbidden', { status: 403, headers: { 'content-type': 'text/html' } })
        }
        if (url === 'https://dl.acm.org/doi/pdf/10.1145/999.888') {
          return new Response(toChunkedStream([mirrorPdf]), {
            status: 200,
            headers: { 'content-type': 'application/pdf' }
          })
        }
        return new Response('not found', { status: 404 })
      }
    })

    const res = await svc.openFromUrl({ url: '10.1145/999.888', temporary: true })
    expect(res.status).toBe('imported')
    if (res.status === 'requires-web-login') throw new Error('expected imported via fallback')
    expect(res.resolvedPdfUrl).toBe('https://dl.acm.org/doi/pdf/10.1145/999.888')
    expect(seenUrls).toEqual([
      'https://api.openalex.org/works/https://doi.org/10.1145/999.888',
      'https://custom-mirror.example.org/files/paper.pdf',
      'https://dl.acm.org/doi/pdf/10.1145/999.888'
    ])
  })

  it('WebPdfService.openFromUrl 在 403 后优先静默复用已保存 Cookie，未命中时平滑退回内嵌验证 (合成素材)', async () => {
    const authPdf = makeSyntheticPdf('cookie-reused-pdf')
    const cookieFetchMock = vi.fn(async (_url: URL, headers: Record<string, string>) => {
      expect(headers['User-Agent']).toBe('Chrome/Test-Cookie-UA')
      return new Response(toChunkedStream([authPdf]), {
        status: 200,
        headers: { 'content-type': 'application/pdf' }
      })
    })
    const hasCookiesMock = vi.fn(async () => true)

    const svc = new WebPdfService({
      documents,
      fetchImpl: async () => new Response('Forbidden 403', { status: 403, headers: { 'content-type': 'text/html' } }),
      cookieFetch: {
        hasPersistedCookies: hasCookiesMock,
        fetchWithCookies: cookieFetchMock,
        getUserAgent: () => 'Chrome/Test-Cookie-UA'
      }
    })

    const res = await svc.openFromUrl({
      url: 'https://dl.acm.org/doi/pdf/10.1145/3342195.3387522',
      title: 'Can far memory improve job throughput?',
      temporary: false
    })
    expect(hasCookiesMock).toHaveBeenCalledTimes(1)
    expect(cookieFetchMock).toHaveBeenCalledTimes(1)
    expect(res.status).toBe('imported')
    if (res.status === 'requires-web-login') throw new Error('expected silent cookie import')
    expect(res.document.isTemporary).toBeUndefined()

    // 若目标站点无已保存 Cookie，则不发起额外带 Cookie 请求，直接返回 requires-web-login
    const emptyCookieFetch = vi.fn(async () => new Response('should not run', { status: 500 }))
    const svcNoCookie = new WebPdfService({
      documents,
      fetchImpl: async () => new Response('Forbidden 403', { status: 403, headers: { 'content-type': 'text/html' } }),
      cookieFetch: {
        hasPersistedCookies: async () => false,
        fetchWithCookies: emptyCookieFetch
      }
    })
    const blocked = await svcNoCookie.openFromUrl({
      url: 'https://dl.acm.org/doi/10.1145/3342195.3387522',
      temporary: false
    })
    expect(blocked.status).toBe('requires-web-login')
    expect(emptyCookieFetch).not.toHaveBeenCalled()
  })

  it('静默身份认证只发往 Cookie 匹配的站点，来自其他来源的 PDF 跳转匿名获取（合成素材）', async () => {
    const landingUrl = 'https://publisher.example.invalid/paper'
    const pdfUrl = 'https://repository.example.invalid/paper.pdf'
    const anonymousFetch = vi.fn<typeof fetch>(async input =>
      String(input) === pdfUrl
        ? new Response(toChunkedStream([makeSyntheticPdf('cross-origin-download')]), {
            headers: { 'content-type': 'application/pdf' }
          })
        : new Response(null, { status: 403 })
    )
    const authenticatedFetch = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: pdfUrl }
    }))
    const service = new WebPdfService({
      documents,
      fetchImpl: anonymousFetch,
      cookieFetch: {
        hasPersistedCookies: async url => url.toString() === landingUrl,
        fetchWithCookies: authenticatedFetch
      }
    })

    await expect(service.openFromUrl({ url: landingUrl, temporary: false }))
      .resolves.toMatchObject({ status: 'imported', resolvedPdfUrl: pdfUrl })
    expect(authenticatedFetch).toHaveBeenCalledExactlyOnceWith(new URL(landingUrl), expect.any(Object), expect.any(AbortSignal))
    expect(anonymousFetch.mock.calls.map(([input]) => String(input))).toEqual([landingUrl, pdfUrl])
  })

  it('文献库清空时，正在等待网页的操作收到取消信号并退出（合成素材）', async () => {
    const controller = new AbortController()
    let markRequestStarted!: (signal: AbortSignal) => void
    const requestStarted = new Promise<AbortSignal>(resolve => { markRequestStarted = resolve })
    const service = new WebPdfService({
      documents,
      fetchImpl: async (_input, init) => {
        const signal = init?.signal
        if (!signal) throw new Error('expected request signal')
        markRequestStarted(signal)
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
    })
    const operation = service.openFromUrl({ url: 'https://publisher.example.invalid/paper.pdf' }, controller.signal)
    const rejected = expect(operation).rejects.toThrow('synthetic library reset')
    const requestSignal = await requestStarted
    controller.abort(new Error('synthetic library reset'))
    expect(requestSignal.aborted).toBe(true)
    await rejected
    expect(db.listDocuments()).toEqual([])
  })

  it('clampWebTabBounds 与左侧待验证队列持久化边界校验 (合成素材)', () => {
    expect(clampWebTabBounds({ x: -20.4, y: 88.6, width: 1400.2, height: 900.9 }, [1280, 720])).toEqual({
      x: 0,
      y: 89,
      width: 1280,
      height: 631
    })
    expect(clampWebTabBounds({ x: 1500, y: 900, width: 300, height: 200 }, [1280, 720])).toEqual({
      x: 1280,
      y: 720,
      width: 0,
      height: 0
    })

    const store = new Map<string, string>()
    const fakeStorage = {
      get length() {
        return store.size
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      removeItem: (key: string) => {
        store.delete(key)
      },
      setItem: (key: string, value: string) => {
        store.set(key, value)
      }
    } as Storage

    const items: PendingWebImportItem[] = [
      {
        id: 'p-downloading',
        url: 'https://arxiv.org/pdf/2006.10726.pdf',
        title: 'AIFM',
        status: 'downloading',
        createdAt: 100
      },
      {
        id: 'p-verifying',
        url: 'https://dl.acm.org/doi/10.1145/3342195.3387522',
        landingUrl: 'https://dl.acm.org/doi/10.1145/3342195.3387522',
        title: 'Can far memory improve job throughput?',
        meta: '2020 · EuroSys',
        status: 'verifying',
        webTabId: 'tab-1',
        createdAt: 200
      }
    ]
    savePersistedPendingWebImports(fakeStorage, items)
    const restored = loadPersistedPendingWebImports(fakeStorage)
    expect(restored).toHaveLength(1)
    expect(restored[0].id).toBe('p-verifying')
    expect(restored[0].status).toBe('needs-auth')
    expect(restored[0].webTabId).toBeUndefined()
    const sameTitle = { ...restored[0], id: 'synthetic-other', url: 'https://example.invalid/other.pdf' }
    expect(findMatchingPendingWebImport(restored, sameTitle)).toBeNull()
    expect(findMatchingPendingWebImport([...restored, sameTitle], { title: sameTitle.title })).toBeNull()
    expect(findMatchingPendingWebImport([...restored, sameTitle], sameTitle)?.id).toBe(sameTitle.id)

    expect(
      findMatchingPendingWebImport(restored, {
        title: 'can far memory improve job throughput'
      })?.id
    ).toBe('p-verifying')
    expect(derivePendingItemTitle(undefined, 'https://arxiv.org/pdf/2006.10726.pdf')).toBe('2006.10726')
  })
})
