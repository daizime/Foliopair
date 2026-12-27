import { dialog } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { CHANNELS } from '../../shared/contracts'
import {
  createAnnotationArgsSchema,
  deleteAnnotationArgsSchema,
  exportAnnotationsArgsSchema,
  exportBackupArgsSchema,
  exportFolderBibtexArgsSchema,
  exportFolderPdfsArgsSchema,
  exportMarkdownContentArgsSchema,
  exportSlideDeckPptxArgsSchema,
  importFolderArgsSchema,
  listAnnotationsArgsSchema,
  noArgsSchema,
  updateAnnotationArgsSchema
} from '../../shared/schemas'
import { formatAnnotationsMarkdown } from '../services/annotation-export'
import type { BackupService } from '../services/backup-service'
import type { LibraryDatabase } from '../services/database'
import { buildAcademicPptxBuffer } from '../services/pptx-builder'
import { ZIP_ARCHIVE_LIMITS } from '../services/zip-archive'
import type { RegisterHandler } from './types'

export function registerExports(
  handle: RegisterHandler,
  database: LibraryDatabase,
  backups?: BackupService
): void {
  handle(CHANNELS.exportSlideDeckPptx, async (window, args) => {
    const [deck] = exportSlideDeckPptxArgsSchema.parse(args)
    const safeStem = deck.deckTitle.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'foliopair-slides'
    const result = await dialog.showSaveDialog(window, {
      title: '导出学术汇报 PPTX',
      defaultPath: `${safeStem}.pptx`,
      filters: [{ name: 'PowerPoint 演示文稿', extensions: ['pptx'] }]
    })
    if (result.canceled || !result.filePath) {
      return { canceled: true, slideCount: deck.slides.length }
    }
    const pptxBuffer = buildAcademicPptxBuffer(deck)
    await writeFile(result.filePath, pptxBuffer)
    return { canceled: false, fileName: basename(result.filePath), slideCount: deck.slides.length }
  })

  handle(CHANNELS.exportMarkdownContent, async (window, args) => {
    const [suggestedName, markdown] = exportMarkdownContentArgsSchema.parse(args)
    const safeStem = suggestedName.replace(/[\\/:*?"<>|]/g, '_').replace(/\.md$/i, '').slice(0, 80) || 'foliopair-summary'
    const result = await dialog.showSaveDialog(window, {
      title: '导出精读总结 Markdown',
      defaultPath: `${safeStem}.md`,
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }]
    })
    if (result.canceled || !result.filePath) {
      return { canceled: true }
    }
    await writeFile(result.filePath, markdown, 'utf8')
    return { canceled: false, fileName: basename(result.filePath) }
  })

  handle(CHANNELS.listAnnotations, (_window, args) => {
    const [documentId] = listAnnotationsArgsSchema.parse(args)
    return database.listAnnotations(documentId)
  })
  handle(CHANNELS.createAnnotation, (_window, args) => {
    const [input] = createAnnotationArgsSchema.parse(args)
    return database.createAnnotation(input)
  })
  handle(CHANNELS.updateAnnotation, (_window, args) => {
    const [input] = updateAnnotationArgsSchema.parse(args)
    return database.updateAnnotation(input)
  })
  handle(CHANNELS.deleteAnnotation, (_window, args) => {
    const [annotationId] = deleteAnnotationArgsSchema.parse(args)
    database.deleteAnnotation(annotationId)
  })
  handle(CHANNELS.exportAnnotationsMarkdown, async (window, args) => {
    const [documentId] = exportAnnotationsArgsSchema.parse(args)
    const document = database.getDocument(documentId)
    if (!document) throw new Error('文献不存在，请重新选择文献。')
    const annotations = database.listAnnotations(document.id)
    const markdown = formatAnnotationsMarkdown(document, annotations)
    const safeStem = (document.displayTitle || 'foliopair-notes').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
    const result = await dialog.showSaveDialog(window, {
      title: '导出批注为 Markdown',
      defaultPath: `${safeStem}-批注.md`,
      filters: [{ name: 'Markdown 文件', extensions: ['md'] }]
    })
    if (result.canceled || !result.filePath) {
      return { canceled: true, markdown, count: annotations.length }
    }
    await writeFile(result.filePath, markdown, 'utf8')
    return { canceled: false, markdown, count: annotations.length, fileName: basename(result.filePath) }
  })

  if (backups) {
    handle(CHANNELS.exportBackup, async (window, args) => {
      const [includeResearch = false] = exportBackupArgsSchema.parse(args)
      const dateTag = new Date().toISOString().slice(0, 10)
      const selection = await dialog.showSaveDialog(window, {
        title: includeResearch ? '导出备份（含科研主题、笔记与摘录）' : '导出文献库一键备份包',
        defaultPath: `Foliopair-Backup-${dateTag}.zip`,
        filters: [{ name: 'Foliopair 备份压缩包', extensions: ['zip'] }]
      })
      if (selection.canceled || !selection.filePath) {
        return {
          canceled: true,
          documentCount: 0,
          annotationCount: 0,
          translationCount: 0,
          glossaryCount: 0
        }
      }
      const exported = await backups.exportBackupArchive(includeResearch)
      await writeFile(selection.filePath, exported.zipBuffer)
      return {
        canceled: false,
        fileName: basename(selection.filePath),
        documentCount: exported.documentCount,
        annotationCount: exported.annotationCount,
        translationCount: exported.translationCount,
        glossaryCount: exported.glossaryCount,
        ...(includeResearch && { researchCount: exported.researchCount })
      }
    })

    handle(CHANNELS.importBackup, async (window, args) => {
      noArgsSchema.parse(args)
      const selection = await dialog.showOpenDialog(window, {
        title: '选择 Foliopair 备份压缩包',
        properties: ['openFile'],
        filters: [{ name: 'Foliopair 备份压缩包', extensions: ['zip'] }]
      })
      if (selection.canceled || !selection.filePaths[0]) {
        return {
          canceled: true,
          importedDocuments: 0,
          existingDocuments: 0,
          restoredAnnotations: 0,
          restoredTranslations: 0,
          restoredGlossary: 0
        }
      }
      const zipPath = selection.filePaths[0]
      const info = await stat(zipPath)
      if (!info.isFile() || info.size === 0 || info.size > ZIP_ARCHIVE_LIMITS.maxArchiveBytes) {
        throw new Error('备份文件无效或体积超过 512 MiB 上限。')
      }
      const bytes = await readFile(zipPath)
      const imported = await backups.importBackupArchive(bytes)
      return {
        canceled: false,
        fileName: basename(zipPath),
        ...imported
      }
    })

    handle(CHANNELS.exportFolderPdfs, async (window, args) => {
      const [input] = exportFolderPdfsArgsSchema.parse(args)
      if (input.scope === 'folder' && !database.getFolder(input.folderId!)) {
        throw new Error('要导出的分类文件夹不存在。')
      }
      const selection = await dialog.showOpenDialog(window, {
        title: '选择导出分类 PDF 的目标目录',
        properties: ['openDirectory', 'createDirectory']
      })
      if (selection.canceled || !selection.filePaths[0]) {
        return {
          canceled: true,
          exportedCount: 0,
          folderCount: 0,
          exportedNotesCount: 0
        }
      }
      const exported = await backups.exportFoldersToDirectory(selection.filePaths[0], input)
      return {
        canceled: false,
        ...exported
      }
    })

    handle(CHANNELS.importFolder, async (window, args) => {
      const [input] = importFolderArgsSchema.parse(args)
      const parentFolderId = input?.parentFolderId ?? null
      if (parentFolderId && !database.getFolder(parentFolderId)) {
        throw new Error('目标父分类文件夹不存在。')
      }
      const selection = await dialog.showOpenDialog(window, {
        title: '选择要导入的本地文献文件夹',
        properties: ['openDirectory']
      })
      if (selection.canceled || !selection.filePaths[0]) {
        return {
          canceled: true,
          importedCount: 0,
          duplicateCount: 0,
          skippedCount: 0,
          createdFolderCount: 0,
          assignedCount: 0,
          folderIds: [],
          documentIds: []
        }
      }
      const imported = await backups.importFolderFromDirectory(selection.filePaths[0], parentFolderId)
      return {
        canceled: false,
        ...imported
      }
    })

    handle(CHANNELS.exportFolderBibtex, async (window, args) => {
      const [input] = exportFolderBibtexArgsSchema.parse(args)
      const built = backups.buildFolderBibtex(input)
      if (built.count === 0) {
        return { canceled: true, count: 0 }
      }
      const selection = await dialog.showSaveDialog(window, {
        title: '批量导出 BibTeX (.bib)',
        defaultPath: built.defaultFilename,
        filters: [{ name: 'BibTeX 参考文献文件', extensions: ['bib'] }]
      })
      if (selection.canceled || !selection.filePath) {
        return { canceled: true, count: built.count }
      }
      await writeFile(selection.filePath, built.bibtex, 'utf8')
      return {
        canceled: false,
        fileName: basename(selection.filePath),
        count: built.count
      }
    })
  }
}
