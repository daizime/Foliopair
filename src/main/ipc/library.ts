import { dialog } from 'electron'
import { basename } from 'node:path'
import {
  CHANNELS,
  type ImportPdfBatchFailure,
  type ImportResult,
  type OpenWebPdfResult
} from '../../shared/contracts'
import {
  closeWebTabArgsSchema,
  createFolderArgsSchema,
  deleteFolderArgsSchema,
  deleteDocumentArgsSchema,
  documentIdArgsSchema,
  importPdfBytesArgsSchema,
  indexOriginalPagesArgsSchema,
  listReaderProgressArgsSchema,
  navigateWebTabArgsSchema,
  noArgsSchema,
  openWebFetchWindowArgsSchema,
  openWebPdfArgsSchema,
  openWebTabArgsSchema,
  pageCountArgsSchema,
  promoteTemporaryDocumentArgsSchema,
  readerStateArgsSchema,
  renameDocumentArgsSchema,
  saveWebPdfSettingsArgsSchema,
  searchLibraryArgsSchema,
  setWebTabBoundsArgsSchema,
  updateDocumentMetaArgsSchema,
  updateFolderArgsSchema
} from '../../shared/schemas'
import type { LibraryDatabase } from '../services/database'
import type { DocumentService } from '../services/document-service'
import type { QuickTranslateService } from '../services/quick-translate-service'
import type { TranslationService } from '../services/translation-service'
import type { RegisterHandler, WebPdfActions } from './types'

export function registerLibrary(
  handle: RegisterHandler,
  database: LibraryDatabase,
  documents: DocumentService,
  translations?: TranslationService,
  webPdf?: WebPdfActions,
  quickTranslate?: QuickTranslateService
): () => void {
  let resettingLibrary = false
  let webImportCancellation = new AbortController()
  const pendingWebImports = new Set<Promise<OpenWebPdfResult>>()
  const ensureLibraryAvailable = (): void => {
    if (resettingLibrary) throw new Error('正在清空文献库，请稍后重试。')
  }

  handle(CHANNELS.importPdf, async (window, args) => {
    noArgsSchema.parse(args)
    const selection = await dialog.showOpenDialog(window, {
      title: '导入 PDF 文献（支持多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF 文献', extensions: ['pdf'] }]
    })
    if (selection.canceled || selection.filePaths.length === 0) {
      return { canceled: true, results: [], failures: [] }
    }
    const results: ImportResult[] = []
    const failures: ImportPdfBatchFailure[] = []
    for (const filePath of selection.filePaths) {
      try {
        results.push(await documents.importFile(filePath))
      } catch (error: unknown) {
        failures.push({
          filename: basename(filePath) || filePath,
          reason: error instanceof Error ? error.message : '导入失败，请重试。'
        })
      }
    }
    return { canceled: false, results, failures }
  })
  handle(CHANNELS.importPdfBytes, (_window, args) => {
    const [{ originalFilename, bytes }] = importPdfBytesArgsSchema.parse(args)
    return documents.importBuffer(originalFilename, bytes)
  })
  handle(CHANNELS.listDocuments, (_window, args) => { noArgsSchema.parse(args); return database.listDocuments() })
  handle(CHANNELS.readPdfBytes, (_window, args) => { const [id] = documentIdArgsSchema.parse(args); return documents.readPdfBytes(id) })
  handle(CHANNELS.updatePageCount, (_window, args) => { const [id, count] = pageCountArgsSchema.parse(args); database.updatePageCount(id, count) })
  handle(CHANNELS.renameDocument, (_window, args) => {
    const [id, displayTitle] = renameDocumentArgsSchema.parse(args)
    return database.renameDocument(id, displayTitle)
  })
  handle(CHANNELS.updateDocumentMeta, (_window, args) => {
    const [input] = updateDocumentMetaArgsSchema.parse(args)
    return database.updateDocumentMeta(input)
  })
  handle(CHANNELS.deleteDocument, (_window, args) => {
    const [id, temporaryOnly] = deleteDocumentArgsSchema.parse(args)
    translations?.cancel(id)
    return temporaryOnly ? documents.deleteDocument(id, true) : documents.moveToTrash(id)
  })
  handle(CHANNELS.listTrash, (_window, args) => {
    noArgsSchema.parse(args)
    return database.listTrash()
  })
  handle(CHANNELS.restoreDocument, (_window, args) => {
    const [id] = documentIdArgsSchema.parse(args)
    ensureLibraryAvailable()
    return documents.restoreDocument(id)
  })
  handle(CHANNELS.purgeDocument, (_window, args) => {
    const [id] = documentIdArgsSchema.parse(args)
    ensureLibraryAvailable()
    return documents.purgeDocument(id)
  })
  handle(CHANNELS.resetLibrary, (_window, args) => {
    noArgsSchema.parse(args)
    ensureLibraryAvailable()
    resettingLibrary = true
    return (async () => {
      try {
        translations?.cancel()
        quickTranslate?.clearCache()
        if (webPdf) {
          webImportCancellation.abort(new Error('文献库清空，已停止网页获取。'))
          await Promise.all([webPdf.closeAllWebTabs(), Promise.allSettled(pendingWebImports)])
        }
        return await documents.resetLibrary()
      } finally {
        webImportCancellation = new AbortController()
        resettingLibrary = false
      }
    })()
  })
  handle(CHANNELS.listFolders, (_window, args) => {
    noArgsSchema.parse(args)
    return database.listFolders()
  })
  handle(CHANNELS.createFolder, (_window, args) => {
    const [input] = createFolderArgsSchema.parse(args)
    return database.createFolder(input)
  })
  handle(CHANNELS.updateFolder, (_window, args) => {
    const [input] = updateFolderArgsSchema.parse(args)
    return database.updateFolder(input)
  })
  handle(CHANNELS.deleteFolder, (_window, args) => {
    const [folderId] = deleteFolderArgsSchema.parse(args)
    database.deleteFolder(folderId)
  })
  handle(CHANNELS.getReaderState, (_window, args) => { const [id] = documentIdArgsSchema.parse(args); return database.getReaderState(id) })
  handle(CHANNELS.saveReaderState, (_window, args) => { const [state] = readerStateArgsSchema.parse(args); database.saveReaderState({ ...state, updatedAt: new Date().toISOString() }) })
  handle(CHANNELS.listReaderProgress, (_window, args) => {
    listReaderProgressArgsSchema.parse(args)
    return database.listReaderProgress()
  })
  handle(CHANNELS.searchLibrary, (_window, args) => {
    const [query, scope] = searchLibraryArgsSchema.parse(args)
    return database.searchLibrary(query, scope)
  })
  handle(CHANNELS.getOriginalIndex, (_window, args) => {
    const [id] = documentIdArgsSchema.parse(args)
    ensureLibraryAvailable()
    return database.getOriginalIndex(id)
  })
  handle(CHANNELS.indexOriginalPages, (_window, args) => {
    const [batch] = indexOriginalPagesArgsSchema.parse(args)
    ensureLibraryAvailable()
    database.indexOriginalPages(batch)
  })

  handle(CHANNELS.listTemporaryDocuments, (_window, args) => {
    noArgsSchema.parse(args)
    return database.listTemporaryDocuments()
  })
  handle(CHANNELS.promoteTemporaryDocument, (_window, args) => {
    const [input] = promoteTemporaryDocumentArgsSchema.parse(args)
    return documents.promoteTemporaryDocument(input.documentId, {
      displayTitle: input.displayTitle,
      folderId: input.folderId,
      tags: input.tags
    })
  })
  handle(CHANNELS.clearTemporaryDocuments, (_window, args) => {
    noArgsSchema.parse(args)
    return documents.cleanupTemporaryDocuments(id => translations?.cancel(id))
  })

  if (webPdf) {
    handle(CHANNELS.openWebPdf, (_window, args) => {
      const [input] = openWebPdfArgsSchema.parse(args)
      ensureLibraryAvailable()
      const pending = webPdf.openFromUrl(input, webImportCancellation.signal)
      pendingWebImports.add(pending)
      return pending.finally(() => { pendingWebImports.delete(pending) })
    })
    handle(CHANNELS.openWebFetchWindow, (_window, args) => {
      const [input] = openWebFetchWindowArgsSchema.parse(args)
      ensureLibraryAvailable()
      return webPdf.openFetchWindow(input)
    })
    handle(CHANNELS.openWebTab, (_window, args) => {
      const [input] = openWebTabArgsSchema.parse(args)
      ensureLibraryAvailable()
      return webPdf.openWebTab(input)
    })
    handle(CHANNELS.setWebTabBounds, (_window, args) => {
      const [input] = setWebTabBoundsArgsSchema.parse(args)
      webPdf.setWebTabBounds(input)
    })
    handle(CHANNELS.navigateWebTab, (_window, args) => {
      const [input] = navigateWebTabArgsSchema.parse(args)
      webPdf.navigateWebTab(input)
    })
    handle(CHANNELS.closeWebTab, (_window, args) => {
      const [tabId] = closeWebTabArgsSchema.parse(args)
      return webPdf.closeWebTab(tabId)
    })
    handle(CHANNELS.getWebPdfSettings, (_window, args) => {
      noArgsSchema.parse(args)
      return webPdf.getSettings()
    })
    handle(CHANNELS.saveWebPdfSettings, (_window, args) => {
      const [input] = saveWebPdfSettingsArgsSchema.parse(args)
      return webPdf.saveSettings(input)
    })
    handle(CHANNELS.clearWebFetchSession, (_window, args) => {
      noArgsSchema.parse(args)
      return webPdf.clearPersistedSession()
    })
  }
  return ensureLibraryAvailable
}
