import type Database from 'better-sqlite3'
import type { BookSummary, ResearchBook, ResearchSource } from '../../../shared/research'
import { documentIdSchema, researchBookSchema } from '../../../shared/schemas'

const conflict = '研究主题或来源已发生变化。请重新打开后再编辑。'

export class ResearchStore {
  constructor(private readonly db: Database.Database) {}

  list(): BookSummary[] {
    return this.db.prepare('SELECT id, title, revision FROM research_books ORDER BY updated_at DESC, id').all() as BookSummary[]
  }

  private sources(id: string, hidden: boolean): ResearchSource[] {
    const rows = this.db.prepare(`
      SELECT document_id, cards FROM research_sources WHERE book_id = ?
        AND document_id ${hidden ? 'IN' : 'NOT IN'} (SELECT document_id FROM document_trash)
      ORDER BY ordinal, document_id
    `).all(id) as Array<{ document_id: string; cards: string }>
    return rows.map(row => ({ documentId: row.document_id, cards: JSON.parse(row.cards) }))
  }

  load(id: string, revision?: number): ResearchBook {
    const row = this.db.prepare('SELECT id, title, revision, question, notes, draft, dimensions FROM research_books WHERE id = ?')
      .get(documentIdSchema.parse(id)) as (BookSummary & { dimensions: string }) | undefined
    if (!row || (revision !== undefined && revision !== row.revision)) throw new Error(conflict)
    return researchBookSchema.parse({ ...row, dimensions: JSON.parse(row.dimensions), sources: this.sources(id, false) })
  }

  save(input: ResearchBook): ResearchBook {
    const book = researchBookSchema.parse(input)
    return this.db.transaction(() => {
      const { id, title, revision, question, notes, draft, dimensions, sources } = book
      const visible = this.db.prepare('SELECT page_count FROM active_documents WHERE id = ? AND is_temporary = 0')
      for (const source of sources) {
        const doc = visible.get(source.documentId) as { page_count: number | null } | undefined
        if (!doc) throw new Error('只能使用正式在库文献，请先入库或恢复文献。')
        if (source.cards.some(card => doc.page_count === null || card.endPage > doc.page_count)) {
          throw new Error('请先打开文献，核对 PDF 页码范围。')
        }
      }
      // 回收站的证据不向界面返回，也不能被其他编辑覆盖或挤出主题容量。
      const hidden = this.sources(id, true)
      if (hidden.length && !researchBookSchema.safeParse({ ...book, sources: [...sources, ...hidden] }).success) {
        throw new Error('请保留回收站文献所用的维度和容量，或先恢复文献。')
      }
      const values = [title, question, notes, draft, JSON.stringify(dimensions), new Date().toISOString(), id]
      const result = revision === 0
        ? this.db.prepare(`INSERT OR IGNORE INTO research_books
            (title, question, notes, draft, dimensions, updated_at, id, revision) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`).run(...values)
        : this.db.prepare(`UPDATE research_books SET title = ?, question = ?, notes = ?, draft = ?, dimensions = ?,
            updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`).run(...values, revision)
      if (!result.changes) throw new Error(conflict)
      this.db.prepare('DELETE FROM research_sources WHERE book_id = ? AND document_id IN (SELECT id FROM active_documents)').run(id)
      const insert = this.db.prepare('INSERT INTO research_sources (book_id, document_id, ordinal, cards) VALUES (?, ?, ?, ?)')
      // 此时表中仍有回收站的来源，跳过其列号，避免恢复后同列的两篇被 UUID 重排。
      const reserved = new Set((this.db.prepare('SELECT ordinal FROM research_sources WHERE book_id = ?')
        .all(id) as Array<{ ordinal: number }>).map(row => row.ordinal))
      let ordinal = 0
      for (const source of sources) {
        while (reserved.has(ordinal)) ordinal++
        insert.run(id, source.documentId, ordinal++, JSON.stringify(source.cards))
      }
      return this.load(id)
    })()
  }

  /** 只恢复尚不存在的主题。重复导入及旧备份均不得覆盖当前设备上的修订。 */
  restoreMissing(books: ResearchBook[]) {
    if (!books.length) return 0
    return this.db.transaction(() => {
      const find = this.db.prepare('SELECT 1 FROM research_books WHERE id = ?')
      let restored = 0
      for (const book of books) {
        if (find.get(book.id)) continue
        this.save({ ...book, revision: 0 })
        restored++
      }
      return restored
    })()
  }

  remove(id: string, revision: number) {
    const result = this.db.prepare('DELETE FROM research_books WHERE id = ? AND revision = ?')
      .run(documentIdSchema.parse(id), revision)
    if (!result.changes) throw new Error(conflict)
  }

  invalidate(documentId: string) {
    this.db.prepare(`UPDATE research_books SET revision = revision + 1 WHERE id IN
      (SELECT book_id FROM research_sources WHERE document_id = ?)`).run(documentId)
  }
}
