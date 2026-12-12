import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { DataDirectory, LIBRARY_DATABASE_FILENAME, libraryDatabasePath } from '../../src/main/services/data-directory'
import { DocumentService } from '../../src/main/services/document-service'
import { LibraryDatabase } from '../../src/main/services/database'

describe('数据目录迁移', () => {
  let root: string
  let source: string
  let target: string
  let control: string
  let installation: string
  const openStorage = (): DataDirectory => new DataDirectory(control, join(root, 'Foliopair'), source, installation)

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'foliopair-storage-test-'))
    source = join(root, 'PaperFlow')
    target = join(root, '新文献库')
    control = join(root, 'Control')
    installation = join(root, 'Programs')
    for (const path of [source, target, control, installation]) mkdirSync(path)
  })

  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  async function createLegacyLibrary() {
    const database = new LibraryDatabase(join(source, 'paperflow.sqlite'))
    const validate = async (bytes: Uint8Array): Promise<number> => (await PDFDocument.load(bytes)).getPageCount()
    try {
      const service = new DocumentService(database, join(source, 'library'), validate)
      const fixture = await PDFDocument.create()
      fixture.setTitle('原创合成数据迁移测试 PDF')
      fixture.addPage()
      const bytes = Buffer.from(await fixture.save())
      const { document } = await service.importBuffer('合成文献.pdf', bytes)
      database.setSetting('ui:theme', 'sepia')
      database.saveReaderState({ documentId: document.id, pageNumber: 1, scale: 1.5, updatedAt: new Date().toISOString() })
      mkdirSync(join(source, 'Local Storage'))
      writeFileSync(join(source, 'Local Storage', 'fixture-config'), '合成设置内容')
      return { document, bytes, validate }
    } finally {
      database.close()
    }
  }

  it('兼容安装器 Unicode 配置，在确认新库成功读取后清理旧文献与设置', async () => {
    const { document, bytes, validate } = await createLegacyLibrary()
    writeFileSync(join(control, 'data-dir.txt'), Buffer.from(`\ufeff${source}`, 'utf16le'))
    writeFileSync(join(source, '用户另外保存的文件.txt'), '应当保留')
    const first = openStorage()
    expect(first.resolveDirectory()).toBe(source)
    first.requestMove(source, target)

    const restarted = openStorage()
    expect(restarted.prepareStartup().directory).toBe(target)
    expect(libraryDatabasePath(target)).toBe(join(target, LIBRARY_DATABASE_FILENAME))
    expect(existsSync(join(source, 'paperflow.sqlite'))).toBe(true)
    const db = new LibraryDatabase(libraryDatabasePath(target))
    try {
      expect(db.listDocuments()).toEqual([document])
      expect(db.getSetting('ui:theme')).toBe('sepia')
      expect(db.getReaderState(document.id)?.scale).toBe(1.5)
      const newLibrary = new DocumentService(db, join(target, 'library'), validate)
      expect(Buffer.from(await newLibrary.readPdfBytes(document.id))).toEqual(bytes)
    } finally {
      db.close()
    }
    expect(readFileSync(join(target, 'Local Storage', 'fixture-config'), 'utf8')).toBe('合成设置内容')
    expect(restarted.finishMove()).toContain('已迁移文献库')
    expect(readdirSync(source)).toEqual(['用户另外保存的文件.txt'])
    expect(openStorage().prepareStartup()).toEqual({ directory: target })
    expect(existsSync(join(target, 'paperflow.sqlite'))).toBe(false)
  })

  it('发现原 PDF 损坏时保留原数据库和目录配置，清理本次临时副本', async () => {
    const { document } = await createLegacyLibrary()
    writeFileSync(join(source, 'library', `${document.id}.pdf`), '损坏的合成内容')
    openStorage().requestMove(source, target)
    const restarted = openStorage()
    expect(restarted.prepareStartup()).toMatchObject({ directory: source, notice: expect.stringContaining('迁移未完成') })
    expect(restarted.finishMove()).toBeUndefined()
    expect(existsSync(join(source, 'paperflow.sqlite'))).toBe(true)
    expect(readdirSync(target)).toEqual([])
    expect(readdirSync(root).some(name => name.endsWith('.moving'))).toBe(false)
  })

  it('原目录在迁移途中发生变化时停止清理', async () => {
    await createLegacyLibrary()
    openStorage().requestMove(source, target)
    const restarted = openStorage()
    expect(restarted.prepareStartup().directory).toBe(target)
    writeFileSync(join(source, 'Local Storage', 'fixture-config'), '迁移完成后被修改')
    expect(restarted.finishMove()).toContain('待清理')
    expect(existsSync(join(source, 'paperflow.sqlite'))).toBe(true)
  })

  it('拒绝覆盖非空目标、原目录的子目录及程序安装目录', () => {
    const nested = join(source, 'nested')
    mkdirSync(nested)
    writeFileSync(join(target, '用户的文件.txt'), '合成内容')
    expect(() => openStorage().requestMove(source, target)).toThrow('空文件夹')
    expect(() => openStorage().requestMove(source, nested)).toThrow('分开')
    expect(() => openStorage().requestMove(source, installation)).toThrow('安装位置')
  })

  it('旧版 paperflow.sqlite 带有未收拢 WAL 日志时仍完整迁移并重命名为 foliopair.sqlite', async () => {
    const { document } = await createLegacyLibrary()
    const raw = new Database(join(source, 'paperflow.sqlite'))
    try {
      raw.pragma('journal_mode = WAL')
      raw.pragma('wal_autocheckpoint = 0')
      const now = new Date().toISOString()
      raw.prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').run('ui:theme', 'dark', now)
      raw.prepare('INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)').run('wal:probe', 'synthetic-wal-frame', now)
      expect(existsSync(join(source, 'paperflow.sqlite-wal'))).toBe(true)

      const stagedCopy = join(root, 'wal-snapshot')
      mkdirSync(stagedCopy)
      for (const name of ['paperflow.sqlite', 'paperflow.sqlite-wal', 'paperflow.sqlite-shm']) {
        if (existsSync(join(source, name))) {
          copyFileSync(join(source, name), join(stagedCopy, name))
        }
      }
      raw.close()
      for (const name of ['paperflow.sqlite', 'paperflow.sqlite-wal', 'paperflow.sqlite-shm']) {
        if (existsSync(join(stagedCopy, name))) {
          copyFileSync(join(stagedCopy, name), join(source, name))
        }
      }
    } finally {
      if (raw.open) raw.close()
    }

    expect(existsSync(join(source, 'paperflow.sqlite-wal'))).toBe(true)
    openStorage().requestMove(source, target)
    const restarted = openStorage()
    expect(restarted.prepareStartup().directory).toBe(target)

    const migratedDb = new LibraryDatabase(libraryDatabasePath(target), { fileMustExist: true })
    try {
      expect(migratedDb.listDocuments()).toEqual([document])
      expect(migratedDb.getSetting('ui:theme')).toBe('dark')
      expect(migratedDb.getSetting('wal:probe')).toBe('synthetic-wal-frame')
    } finally {
      migratedDb.close()
    }

    expect(restarted.finishMove()).toContain('已迁移文献库')
    expect(existsSync(join(source, 'paperflow.sqlite'))).toBe(false)
    expect(existsSync(join(source, 'paperflow.sqlite-wal'))).toBe(false)
    expect(existsSync(join(target, 'paperflow.sqlite'))).toBe(false)
    expect(existsSync(join(target, 'foliopair.sqlite'))).toBe(true)
  })
})
