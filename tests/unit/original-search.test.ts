import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Sqlite from 'better-sqlite3'
import { afterEach, expect, test } from 'vitest'
import { LibraryDatabase } from '../../src/main/services/database'
import { DATABASE_VERSION } from '../../src/main/services/database/migrations'

// 全部为合成文献记录与页面正文，测试使用独立临时数据库。
const resources: Array<() => void> = []
afterEach(() => {
  for (const dispose of resources.splice(0).reverse()) dispose()
})

function library() {
  const root = mkdtempSync(join(tmpdir(), 'foliopair-original-'))
  resources.push(() => rmSync(root, { recursive: true, force: true }))
  const filename = join(root, 'synthetic.sqlite')
  let db = new LibraryDatabase(filename)
  resources.push(() => db.close())
  function insert(isTemporary = false) {
    const id = randomUUID()
    db.insertDocument({
      id, sha256: createHash('sha256').update(id).digest('hex'),
      originalFilename: 'synthetic.pdf', displayTitle: '合成论文', storedFilename: `${id}.pdf`,
      pageCount: null, byteSize: 120, importedAt: new Date().toISOString(), isTemporary
    })
    return id
  }
  return {
    db, filename, insert,
    reopen() {
      db.close()
      db = new LibraryDatabase(filename)
      return db
    }
  }
}

test('模拟 v9 无原文索引的旧库，迁移不影响原有文献和进度，重启后续建缺页', () => {
  const { db, insert, filename, reopen } = library()
  const id = insert()
  db.updatePageCount(id, 3)
  db.saveReaderState({ documentId: id, pageNumber: 2, scale: 1.25, updatedAt: new Date().toISOString() })
  const old = new Sqlite(filename)
  try {
    old.exec(`
      ALTER TABLE annotations DROP COLUMN additional_pages_json;
      DROP TABLE original_pages;
      DROP TABLE original_pages_fts;
      PRAGMA user_version = 9;
    `)
  } finally { old.close() }
  const upgraded = reopen()
  expect(upgraded.getReaderState(id)).toMatchObject({ pageNumber: 2, scale: 1.25 })
  expect(upgraded.getOriginalIndex(id)).toEqual({ pageCount: 3, indexedPages: [], emptyPages: 0 })
  upgraded.indexOriginalPages({ documentId: id, pageCount: 3, pages: [
    { pageNumber: 3, text: '  \t' }, { pageNumber: 1, text: 'First synthetic page' }
  ] })
  const ready = reopen()
  expect(ready.getOriginalIndex(id)).toEqual({ pageCount: 3, indexedPages: [1, 3], emptyPages: 1 })
  ready.indexOriginalPages({ documentId: id, pageCount: 3, pages: [{ pageNumber: 2, text: 'Second page' }] })
  expect(ready.getOriginalIndex(id).indexedPages).toEqual([1, 2, 3])
  expect(ready.searchLibrary('page', 'original').map(hit => hit.pageNumber)).toEqual([1, 2])
  const inspect = new Sqlite(filename, { readonly: true })
  try { expect(inspect.pragma('user_version', { simple: true })).toBe(DATABASE_VERSION) }
  finally { inspect.close() }
})

test('合成 v10 库升级后保留单页批注和全文索引，允许新建跨页批注', () => {
  const { db, insert, filename, reopen } = library()
  const documentId = insert()
  db.indexOriginalPages({ documentId, pageCount: 2, pages: [{ pageNumber: 1, text: 'Synthetic abstract' }] })
  const single = {
    documentId, pageNumber: 1, quoteText: 'Synthetic', note: '原有笔记', color: 'blue' as const,
    rects: [{ x: 1, y: 2, width: 30, height: 10 }], sentenceIds: ['first']
  }
  const legacy = db.createAnnotation(single)
  const old = new Sqlite(filename)
  try {
    old.exec('ALTER TABLE annotations DROP COLUMN additional_pages_json; PRAGMA user_version = 10;')
  } finally { old.close() }
  const upgraded = reopen()
  expect(upgraded.listAnnotations(documentId)).toEqual([legacy])
  expect(upgraded.searchLibrary('abstract', 'original')).toMatchObject([{ documentId, pageNumber: 1 }])
  const multi = upgraded.createAnnotation({
    ...single, additionalPages: [{ pageNumber: 2, rects: single.rects, sentenceIds: ['last'] }]
  })
  expect(reopen().listAnnotations(documentId)).toEqual([legacy, multi])
})

test('按页命中跨行短语、中英文、单字、双字和 FTS/LIKE 字面符号，范围互不串入', () => {
  const { db, insert } = library()
  const id = insert()
  db.indexOriginalPages({ documentId: id, pageCount: 2, pages: [
    { pageNumber: 1, text: 'Synthetic Multi-Head\r\n   Attention. Attention "AND" 50%_ 段落检索' },
    { pageNumber: 2, text: 'An ordinary paragraph with 500' }
  ] })
  expect(db.getDocument(id)?.pageCount).toBe(2)
  for (const query of ['Multi-Head attention', 'Attention', '落检索', '段', '检索', '"AND"', '50%_', '%', '_']) {
    expect(db.searchLibrary(query, 'original')).toMatchObject([
      { documentId: id, source: 'original', query, pageNumber: 1, snippet: expect.stringContaining('Multi-Head Attention') }
    ])
  }
  for (const query of ['" OR *', '%_absent', '500_']) expect(db.searchLibrary(query, 'original')).toEqual([])
  expect(db.searchLibrary('Attention', 'annotation')).toEqual([])
  expect(db.searchLibrary('Attention', 'translation')).toEqual([])
  expect(db.searchLibrary('Attention', 'content')[0].source).toBe('original')
  expect(db.searchLibrary('Attention')[0].source).toBe('original')
})

test('临时文献不能建索引，非法页码、重复页和不匹配页数不写入', () => {
  const { db, insert } = library()
  const temp = insert(true)
  const id = insert()
  const page = { pageNumber: 1, text: 'Synthetic original' }
  expect(() => db.getOriginalIndex(temp)).toThrow('临时')
  expect(() => db.indexOriginalPages({ documentId: temp, pageCount: 1, pages: [page] })).toThrow('临时')
  expect(() => db.indexOriginalPages({ documentId: id, pageCount: 1, pages: [page, page] })).toThrow()
  expect(() => db.indexOriginalPages({ documentId: id, pageCount: 1, pages: [page, { pageNumber: 2, text: 'bad' }] })).toThrow()
  expect(db.getOriginalIndex(id)).toEqual({ pageCount: null, indexedPages: [], emptyPages: 0 })
  db.updatePageCount(id, 2)
  expect(() => db.indexOriginalPages({ documentId: id, pageCount: 1, pages: [page] })).toThrow('页数')
  expect(db.searchLibrary('Synthetic', 'original')).toEqual([])
})

test('替换、删页、单删、清库同步消除旧 FTS 命中，失败的迟到写入不能重建', () => {
  const { db, insert, filename } = library()
  const id = insert()
  const other = insert()
  const write = (documentId: string, text: string) => db.indexOriginalPages({
    documentId, pageCount: 2, pages: [{ pageNumber: 1, text }, { pageNumber: 2, text: 'Appendix' }]
  })
  write(id, 'Previous')
  write(id, 'Current')
  write(other, 'Current')
  expect(db.searchLibrary('Previous', 'original')).toEqual([])
  db.updatePageCount(id, 1)
  expect(db.searchLibrary('Appendix', 'original').map(hit => hit.documentId)).toEqual([other])
  db.deleteDocument(id)
  expect(() => write(id, 'stale')).toThrow()
  expect(db.searchLibrary('Current', 'original').map(hit => hit.documentId)).toEqual([other])
  db.resetLibrary()
  expect(db.searchLibrary('Current', 'original')).toEqual([])
  const inspection = new Sqlite(filename)
  try {
    expect(inspection.prepare('SELECT count(*) FROM original_pages').pluck().get()).toBe(0)
    inspection.exec("INSERT INTO original_pages_fts(original_pages_fts, rank) VALUES ('integrity-check', 1)")
  } finally { inspection.close() }
})
