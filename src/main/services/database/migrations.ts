import type Database from 'better-sqlite3'

export const DATABASE_VERSION = 14

/** 在同一连接、同一事务中按版本依次补齐表结构。失败时保留原库版本。 */
export function migrateDatabase(database: Database.Database): void {
  const version = database.pragma('user_version', { simple: true }) as number
  if (version > DATABASE_VERSION) throw new Error('文献数据库版本较新，请使用更新版本的 Foliopair。')
  if (version === DATABASE_VERSION) return
  database.transaction(() => {
    if (version < 1) {
      database.exec(`
          CREATE TABLE documents (
            id TEXT PRIMARY KEY NOT NULL,
            sha256 TEXT NOT NULL UNIQUE,
            original_filename TEXT NOT NULL,
            display_title TEXT NOT NULL,
            stored_filename TEXT NOT NULL UNIQUE,
            byte_size INTEGER NOT NULL CHECK(byte_size > 0 AND byte_size <= 104857600),
            page_count INTEGER CHECK(page_count IS NULL OR page_count >= 1),
            imported_at TEXT NOT NULL
          );
          CREATE TABLE reader_state (
            document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            page_number INTEGER NOT NULL CHECK(page_number >= 1),
            scale REAL NOT NULL CHECK(scale >= 0.5 AND scale <= 3),
            updated_at TEXT NOT NULL
          );
        `)
    }
    if (version < 2) {
      database.exec(`
          CREATE TABLE IF NOT EXISTS translation_cache (
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            page_number INTEGER NOT NULL CHECK(page_number >= 1),
            block_id TEXT NOT NULL,
            source_hash TEXT NOT NULL,
            target_language TEXT NOT NULL,
            provider_signature TEXT NOT NULL,
            translated_text TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (document_id, page_number, block_id, target_language)
          );
          CREATE INDEX IF NOT EXISTS idx_translation_cache_lookup
            ON translation_cache (document_id, page_number, target_language);
          CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `)
    }
    if (version < 3) {
      database.exec(`
          CREATE TABLE IF NOT EXISTS annotations (
            id TEXT PRIMARY KEY NOT NULL,
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            page_number INTEGER NOT NULL CHECK(page_number >= 1),
            color TEXT NOT NULL,
            quote_text TEXT NOT NULL,
            note TEXT NOT NULL,
            rects_json TEXT NOT NULL,
            sentence_ids_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_annotations_doc_page
            ON annotations (document_id, page_number, created_at);
        `)
    }
    if (version < 4) {
      const columns = database.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>
      const columnNames = new Set(columns.map(col => col.name))
      if (!columnNames.has('starred')) {
        database.exec('ALTER TABLE documents ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;')
      }
      if (!columnNames.has('tags_json')) {
        database.exec("ALTER TABLE documents ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';")
      }
    }
    if (version < 5) {
      database.exec(`
          CREATE TABLE IF NOT EXISTS folders (
            id TEXT PRIMARY KEY NOT NULL,
            parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            faculty_id TEXT NOT NULL DEFAULT '',
            context_summary TEXT NOT NULL DEFAULT '',
            glossary_json TEXT NOT NULL DEFAULT '[]',
            inherit_global_glossary INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_folders_parent
            ON folders (parent_id, name);
        `)
      const columns = database.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>
      const columnNames = new Set(columns.map(col => col.name))
      if (!columnNames.has('folder_id')) {
        database.exec('ALTER TABLE documents ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;')
      }
      database.exec(`
          CREATE INDEX IF NOT EXISTS idx_documents_folder
            ON documents (folder_id);
          PRAGMA user_version = 5;
        `)
    }
    if (version < 6) {
      database.exec(`
          CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY NOT NULL,
            session_key TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
            content TEXT NOT NULL,
            quote_text TEXT NOT NULL DEFAULT '',
            context_summary TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_chat_messages_session
            ON chat_messages (session_key, created_at);
          PRAGMA user_version = 6;
        `)
    }
    if (version < 7) {
      const columns = database.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>
      const columnNames = new Set(columns.map(col => col.name))
      if (!columnNames.has('reading_status')) {
        database.exec("ALTER TABLE documents ADD COLUMN reading_status TEXT NOT NULL DEFAULT 'unread';")
      }
      database.exec('PRAGMA user_version = 7;')
    }
    if (version < 8) {
      const columns = database.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>
      const columnNames = new Set(columns.map(col => col.name))
      if (!columnNames.has('is_temporary')) {
        database.exec('ALTER TABLE documents ADD COLUMN is_temporary INTEGER NOT NULL DEFAULT 0;')
      }
      if (!columnNames.has('source_url')) {
        database.exec('ALTER TABLE documents ADD COLUMN source_url TEXT DEFAULT NULL;')
      }
      database.exec(`
          CREATE INDEX IF NOT EXISTS idx_documents_temporary
            ON documents (is_temporary, imported_at DESC);
          PRAGMA user_version = 8;
        `)
    }
    if (version < 9) {
      const chatCols = database.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>
      const chatColNames = new Set(chatCols.map(col => col.name))
      if (!chatColNames.has('citations_json')) {
        database.exec("ALTER TABLE chat_messages ADD COLUMN citations_json TEXT NOT NULL DEFAULT '[]';")
      }
      database.exec(`
          CREATE TABLE IF NOT EXISTS document_rag_chunks (
            chunk_id TEXT NOT NULL,
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            page_number INTEGER NOT NULL CHECK(page_number >= 1),
            chunk_order INTEGER NOT NULL CHECK(chunk_order >= 0),
            block_key TEXT NOT NULL,
            section_kind TEXT NOT NULL,
            section_heading TEXT NOT NULL DEFAULT '',
            text TEXT NOT NULL,
            search_tokens TEXT NOT NULL DEFAULT '',
            sentence_ids_json TEXT NOT NULL DEFAULT '[]',
            rects_json TEXT NOT NULL DEFAULT '[]',
            source_hash TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (document_id, chunk_id)
          );
          CREATE INDEX IF NOT EXISTS idx_rag_chunks_doc_page
            ON document_rag_chunks (document_id, page_number, chunk_order);
          CREATE VIRTUAL TABLE IF NOT EXISTS document_rag_fts USING fts5(
            chunk_id UNINDEXED,
            document_id UNINDEXED,
            text,
            search_tokens,
            tokenize = 'unicode61 remove_diacritics 2'
          );
          CREATE TABLE IF NOT EXISTS document_rag_embeddings (
            chunk_id TEXT NOT NULL,
            document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
            embedding_model TEXT NOT NULL,
            source_hash TEXT NOT NULL,
            vector_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (document_id, chunk_id, embedding_model),
            FOREIGN KEY (document_id, chunk_id) REFERENCES document_rag_chunks(document_id, chunk_id) ON DELETE CASCADE
          );
          CREATE INDEX IF NOT EXISTS idx_rag_embeddings_doc_model
            ON document_rag_embeddings (document_id, embedding_model);
          PRAGMA user_version = 9;
        `)
    }
    if (version < 10) {
      // 正文只保留一份。外部内容索引由触发器维护，覆盖重建、删除及文献外键级联。
      database.exec(`
        CREATE TABLE original_pages (
          id INTEGER PRIMARY KEY,
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          page_number INTEGER NOT NULL CHECK(page_number >= 1),
          text TEXT NOT NULL,
          UNIQUE (document_id, page_number)
        );
        CREATE VIRTUAL TABLE original_pages_fts USING fts5(
          text, content='original_pages', content_rowid='id', tokenize='trigram'
        );
        CREATE TRIGGER original_pages_insert AFTER INSERT ON original_pages BEGIN
          INSERT INTO original_pages_fts(rowid, text) VALUES (new.id, new.text);
        END;
        CREATE TRIGGER original_pages_delete AFTER DELETE ON original_pages BEGIN
          INSERT INTO original_pages_fts(original_pages_fts, rowid, text) VALUES ('delete', old.id, old.text);
        END;
        CREATE TRIGGER original_pages_update AFTER UPDATE OF text ON original_pages BEGIN
          INSERT INTO original_pages_fts(original_pages_fts, rowid, text) VALUES ('delete', old.id, old.text);
          INSERT INTO original_pages_fts(rowid, text) VALUES (new.id, new.text);
        END;
        PRAGMA user_version = 10;
      `)
    }
    if (version < 11) {
      // 后续页与首页共用同一条批注，编辑、删除和文献级联删除均保持原子性。
      database.exec(`
        ALTER TABLE annotations ADD COLUMN additional_pages_json TEXT NOT NULL DEFAULT '[]'
          CHECK (json_valid(additional_pages_json) AND json_type(additional_pages_json) = 'array');
        PRAGMA user_version = 11;
      `)
    }
    if (version < 12) {
      // 保留原文、进度、译文、批注的外键。清库与永久删除仍由 documents 级联清理。
      database.exec(`
        CREATE TABLE IF NOT EXISTS document_trash (
          document_id TEXT PRIMARY KEY NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          removed_at TEXT NOT NULL
        );
        CREATE VIEW IF NOT EXISTS active_documents AS
          SELECT * FROM documents WHERE id NOT IN (SELECT document_id FROM document_trash);
        PRAGMA user_version = 12;
      `)
    }
    if (version < 13) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS translation_revisions (
          id INTEGER PRIMARY KEY,
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          page_number INTEGER NOT NULL,
          block_id TEXT NOT NULL,
          source_hash TEXT NOT NULL,
          target_language TEXT NOT NULL,
          provider_signature TEXT NOT NULL,
          translated_text TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_translation_history
          ON translation_revisions(document_id, page_number, block_id, target_language, id DESC);
        PRAGMA user_version = 13;
      `)
    }
    if (version < 14) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS research_books (
          id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, title TEXT NOT NULL,
          question TEXT NOT NULL, notes TEXT NOT NULL, draft TEXT NOT NULL,
          dimensions TEXT NOT NULL CHECK(json_valid(dimensions)), updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS research_sources (
          book_id TEXT NOT NULL REFERENCES research_books(id) ON DELETE CASCADE,
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          ordinal INTEGER NOT NULL, cards TEXT NOT NULL CHECK(json_valid(cards)),
          PRIMARY KEY(book_id, document_id), UNIQUE(book_id, ordinal)
        );
        CREATE INDEX IF NOT EXISTS idx_research_document ON research_sources(document_id);
        PRAGMA user_version = 14;
      `)
    }
  })()
}
