import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { ZodError } from 'zod'
import { APP_URL, developmentUrl } from '../services/app-protocol'
import type { BackupService } from '../services/backup-service'
import type { LibraryDatabase } from '../services/database'
import type { DocumentService } from '../services/document-service'
import type { LiteratureSearchService } from '../services/literature-search-service'
import type { QuickTranslateService } from '../services/quick-translate-service'
import type { TranslationService } from '../services/translation-service'
import type { ApplicationActions, RegisterHandler, WebPdfActions } from './types'
import { registerApplication } from './application'
import { registerLibrary } from './library'
import { registerTranslation } from './translation'
import { registerLiterature } from './literature'
import { registerExports } from './exports'
import { registerResearch } from './research'
import { registerQuickTranslate } from './quick-translate'

export type { ApplicationActions, WebPdfActions } from './types'

export function registerIpc(
  getWindow: () => BrowserWindow | null,
  database: LibraryDatabase,
  documents: DocumentService,
  translations?: TranslationService,
  backups?: BackupService,
  literatureSearch?: LiteratureSearchService,
  application?: ApplicationActions,
  webPdf?: WebPdfActions,
  quickTranslate?: QuickTranslateService
): void {
  const guard = (event: IpcMainInvokeEvent): BrowserWindow => {
    const window = getWindow()
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== (developmentUrl() ?? APP_URL)) throw new Error('拒绝不受信任的请求来源。')
    return window
  }
  // 所有模块统一经过来源校验和参数错误处理，包括异步处理器中的 Zod 校验。
  const handle: RegisterHandler = (channel, run) => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const window = guard(event)
      try {
        return await run(window, args)
      } catch (error: unknown) {
        if (error instanceof ZodError) throw new Error('请求参数无效。')
        throw error
      }
    })
  }

  registerApplication(handle, database, application)
  const ensureLibraryAvailable = registerLibrary(handle, database, documents, translations, webPdf, quickTranslate)
  // 清空文献库还会等待网页导入和磁盘操作，期间不得重新启动会写回历史或缓存的请求。
  const handleWithLibrary: RegisterHandler = (channel, run) => handle(channel, (window, args) => {
    ensureLibraryAvailable()
    return run(window, args)
  })
  registerTranslation(handleWithLibrary, getWindow, database, translations, literatureSearch)
  registerLiterature(handle, literatureSearch)
  registerExports(handle, database, backups)
  registerResearch(handleWithLibrary, database, ensureLibraryAvailable)
  registerQuickTranslate(handleWithLibrary, quickTranslate)
}
