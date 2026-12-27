import { dialog } from 'electron'
import { writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { CHANNELS } from '../../shared/contracts'
import {
  deleteResearchArgsSchema, documentIdArgsSchema, exportResearchArgsSchema, noArgsSchema, saveResearchArgsSchema
} from '../../shared/schemas'
import type { LibraryDatabase } from '../services/database'
import { buildResearchExport } from '../services/research-export'
import type { RegisterHandler } from './types'

export function registerResearch(handle: RegisterHandler, database: LibraryDatabase, ensureLibraryAvailable: () => void) {
  handle(CHANNELS.listResearchBooks, (_window, args) => {
    noArgsSchema.parse(args)
    return database.research.list()
  })
  handle(CHANNELS.loadResearchBook, (_window, args) => {
    const [id] = documentIdArgsSchema.parse(args)
    return database.research.load(id)
  })
  handle(CHANNELS.saveResearchBook, (_window, args) => {
    const [book] = saveResearchArgsSchema.parse(args)
    return database.research.save(book)
  })
  handle(CHANNELS.deleteResearchBook, (_window, args) => {
    const [id, revision] = deleteResearchArgsSchema.parse(args)
    database.research.remove(id, revision)
  })
  handle(CHANNELS.exportResearchBook, async (window, args) => {
    const [id, revision, format] = exportResearchArgsSchema.parse(args)
    const current = database.research.load(id, revision)
    const stem = current.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 70)
    const result = await dialog.showSaveDialog(window, {
      title: '导出科研主题', defaultPath: `Foliopair-${stem}.${format}`,
      filters: [{ name: { md: 'Markdown', csv: 'CSV', xlsx: 'Excel' }[format], extensions: [format] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    if (extname(result.filePath).toLowerCase() !== '.' + format) throw new Error('导出文件扩展名不匹配。')
    ensureLibraryAvailable()
    const book = database.research.load(id, revision)
    const titles = new Map(book.sources.map(s => [s.documentId, database.getDocument(s.documentId)!.displayTitle]))
    await writeFile(result.filePath, buildResearchExport(book, titles, format))
    return { canceled: false, fileName: basename(result.filePath) }
  })
}
