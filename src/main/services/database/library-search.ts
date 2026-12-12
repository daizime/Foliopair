import type Database from 'better-sqlite3'
import type { LibrarySearchHit, LibrarySearchScope } from '../../../shared/contracts'
import { librarySearchQuerySchema } from '../../../shared/schemas'
import { parseTagsJson } from './document-tags'

function escapeLikePattern(query: string): string {
  return query.replace(/[\\%_]/g, ch => `\\${ch}`)
}

function buildSearchSnippet(text: string, query: string, maxLen = 110): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  const idx = clean.toLowerCase().indexOf(query.toLowerCase())
  if (idx < 0) return `${clean.slice(0, maxLen - 1).trimEnd()}…`
  const half = Math.floor((maxLen - query.length) / 2)
  const start = Math.max(0, idx - half)
  const end = Math.min(clean.length, start + maxLen)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`
}

/** 仅检索正式文献，按来源独立限制命中数。 */
export function searchLibrary(
  database: Database.Database,
  rawQuery: string,
  scope?: LibrarySearchScope
): LibrarySearchHit[] {
  const query = librarySearchQuerySchema.parse(rawQuery)
  const pattern = `%${escapeLikePattern(query)}%`
  const hits: LibrarySearchHit[] = []

  const docRows = scope ? [] : database
    .prepare(`
        SELECT id, display_title, original_filename, tags_json
        FROM documents
        WHERE is_temporary = 0
          AND (
            display_title LIKE ? ESCAPE '\\'
            OR original_filename LIKE ? ESCAPE '\\'
            OR tags_json LIKE ? ESCAPE '\\'
          )
        ORDER BY imported_at DESC
        LIMIT 15
      `)
    .all(pattern, pattern, pattern) as Array<{
    id: string
    display_title: string
    original_filename: string
    tags_json: string
  }>

  for (const row of docRows) {
    const tags = parseTagsJson(row.tags_json)
    const matchedTag = tags.find(t => t.toLowerCase().includes(query.toLowerCase()))
    const snippet = matchedTag ? `标签：#${matchedTag} · ${row.display_title}` : row.display_title
    hits.push({
      documentId: row.id,
      displayTitle: row.display_title,
      originalFilename: row.original_filename,
      source: 'document',
      pageNumber: null,
      snippet: buildSearchSnippet(snippet, query)
    })
  }

  // 先按来源限定查询再截取，避免标题或另一类结果挤掉批注。
  const limit = !scope ? 15 : scope === 'content' ? 25 : 50
  const annRows = scope === 'translation' ? [] : database
    .prepare(`
        SELECT a.id, a.document_id, d.display_title, d.original_filename, a.page_number, a.quote_text, a.note
        FROM annotations a
        JOIN documents d ON d.id = a.document_id
        WHERE d.is_temporary = 0 AND (a.quote_text LIKE ? ESCAPE '\\' OR a.note LIKE ? ESCAPE '\\')
        ORDER BY a.updated_at DESC, a.id
        LIMIT ?
      `)
    .all(pattern, pattern, limit) as Array<{
    id: string
    document_id: string
    display_title: string
    original_filename: string
    page_number: number
    quote_text: string
    note: string
  }>

  for (const row of annRows) {
    const matchedInNote = row.note.toLowerCase().includes(query.toLowerCase())
    const text = matchedInNote && row.note.trim() ? row.note : row.quote_text
    hits.push({
      documentId: row.document_id,
      displayTitle: row.display_title,
      originalFilename: row.original_filename,
      source: 'annotation',
      annotationId: row.id,
      pageNumber: row.page_number,
      snippet: buildSearchSnippet(text, query)
    })
  }

  const transRows = scope === 'annotation' ? [] : database
    .prepare(`
        SELECT t.document_id, d.display_title, d.original_filename, t.page_number, t.translated_text
        FROM translation_cache t
        JOIN documents d ON d.id = t.document_id
        WHERE d.is_temporary = 0 AND t.translated_text LIKE ? ESCAPE '\\'
        ORDER BY t.updated_at DESC, t.document_id, t.page_number
        LIMIT ?
      `)
    .all(pattern, limit) as Array<{
    document_id: string
    display_title: string
    original_filename: string
    page_number: number
    translated_text: string
  }>

  for (const row of transRows) {
    hits.push({
      documentId: row.document_id,
      displayTitle: row.display_title,
      originalFilename: row.original_filename,
      source: 'translation',
      pageNumber: row.page_number,
      snippet: buildSearchSnippet(row.translated_text, query)
    })
  }

  return scope ? hits : hits.slice(0, 40)
}
