import type Database from 'better-sqlite3'

/** 在同一连接、同一事务中按版本依次补齐表结构。失败时保留原库版本。 */
export function migrateDatabase(database: Database.Database): void {
  const version = database.pragma('user_version', { simple: true }) as number
  if (version > 9) throw new Error('文献数据库版本较新，请使用更新版本的 Foliopair。')
  if (version === 9) return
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
  })()
}
