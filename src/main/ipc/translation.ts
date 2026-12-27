import { BrowserWindow, dialog } from 'electron'
import { writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { CHANNELS } from '../../shared/contracts'
import {
  cancelAiChatArgsSchema,
  cancelTranslationArgsSchema,
  clearChatMessagesArgsSchema,
  deleteCustomAiSkillArgsSchema,
  documentIdArgsSchema,
  explainSelectionArgsSchema,
  exportTranslationDocumentArgsSchema,
  getDocumentRagStatusArgsSchema,
  getDocumentTranslationScopeArgsSchema,
  getPageTranslationsArgsSchema,
  getProviderBalanceArgsSchema,
  isSafeCliToken,
  listChatMessagesArgsSchema,
  listDocumentTranslationsArgsSchema,
  translationHistoryArgsSchema,
  noArgsSchema,
  resetUsageStatsArgsSchema,
  runAiSkillArgsSchema,
  saveCustomAiSkillArgsSchema,
  saveTranslationSettingsArgsSchema,
  saveUsagePreferencesArgsSchema,
  sendAiChatArgsSchema,
  testTranslationConnectionArgsSchema,
  translatePageArgsSchema,
  updateBlockTranslationArgsSchema,
  upsertDocumentRagChunksArgsSchema
} from '../../shared/schemas'
import type { LibraryDatabase } from '../services/database'
import type { LiteratureSearchService } from '../services/literature-search-service'
import { deleteCustomAiSkill, listCustomAiSkills, saveCustomAiSkill } from '../services/custom-skills'
import {
  buildTranslationExportHtml,
  formatTranslationExportMarkdown,
  renderTranslationHtmlToPdfBuffer
} from '../services/translation-export'
import type { TranslationService } from '../services/translation-service'
import { TranslationPageError, type TranslationPageResponse } from '../../shared/translation-failure'
import type { RegisterHandler } from './types'

export function registerTranslation(
  handle: RegisterHandler,
  getWindow: () => BrowserWindow | null,
  database: LibraryDatabase,
  translations?: TranslationService,
  literatureSearch?: LiteratureSearchService
): void {
  if (translations) {
    handle(CHANNELS.getTranslationSettings, (_window, args) => {
      noArgsSchema.parse(args)
      return translations.getSettings()
    })
    handle(CHANNELS.saveTranslationSettings, async (_window, args) => {
      const [input] = saveTranslationSettingsArgsSchema.parse(args)
      if (input.provider === 'cli' && !(await translations.authorizeCliSettings(input)).authorized) {
        throw new Error('已取消本机 AI 程序授权。')
      }
      return translations.saveSettings(input)
    })
    handle(CHANNELS.getDocumentTranslationScope, (_window, args) => {
      const [documentId] = getDocumentTranslationScopeArgsSchema.parse(args)
      return translations.getDocumentTranslationScope(documentId)
    })
    handle(CHANNELS.detectLocalAiClients, async (_window, args) => {
      noArgsSchema.parse(args)
      return translations.detectLocalAiClients()
    })
    handle(CHANNELS.pickCliExecutable, async (window, args) => {
      noArgsSchema.parse(args)
      const selection = await dialog.showOpenDialog(window, {
        title: '选择本机 AI 客户端可执行文件',
        properties: ['openFile'],
        ...(process.platform === 'win32'
          ? {
              filters: [
                { name: '可执行程序 / 命令脚本', extensions: ['exe', 'cmd', 'bat', 'com'] },
                { name: '所有文件', extensions: ['*'] }
              ]
            }
          : {})
      })
      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, filePath: null }
      }
      const filePath = selection.filePaths[0]
      if (!filePath || filePath.length > 512 || !isSafeCliToken(filePath)) {
        throw new Error('所选路径包含不支持的特殊字符或过长（超过 512 个字符）。')
      }
      return { canceled: false, filePath }
    })
    handle(CHANNELS.testTranslationConnection, async (_window, args) => {
      const [draft] = testTranslationConnectionArgsSchema.parse(args)
      if (draft?.provider === 'cli' && !(await translations.authorizeCliSettings(draft)).authorized) {
        throw new Error('已取消本机 AI 程序授权。')
      }
      return translations.testConnection(draft)
    })
    handle(CHANNELS.getProviderBalance, async (_window, args) => {
      const [draft] = getProviderBalanceArgsSchema.parse(args)
      return translations.getProviderBalance(draft)
    })
    handle(CHANNELS.getUsageSummary, (_window, args) => {
      noArgsSchema.parse(args)
      return translations.getUsageSummary()
    })
    handle(CHANNELS.saveUsagePreferences, (_window, args) => {
      const [input] = saveUsagePreferencesArgsSchema.parse(args)
      return translations.saveUsagePreferences(input)
    })
    handle(CHANNELS.resetUsageStats, (_window, args) => {
      const [scope] = resetUsageStatsArgsSchema.parse(args)
      return translations.resetUsageStats(scope)
    })
    handle(CHANNELS.getPageTranslations, (_window, args) => {
      const [documentId, pageNumber] = getPageTranslationsArgsSchema.parse(args)
      return translations.getPageTranslations(documentId, pageNumber)
    })
    handle(CHANNELS.listDocumentTranslations, (_window, args) => {
      const [documentId] = listDocumentTranslationsArgsSchema.parse(args)
      return translations.listDocumentTranslations(documentId)
    })
    handle(CHANNELS.listLibraryActivity, (_window, args) => {
      noArgsSchema.parse(args)
      return database.listLibraryActivity(translations.currentLanguage())
    })
    handle(CHANNELS.translationHistory, (_window, args) => {
      const [id, page, block] = translationHistoryArgsSchema.parse(args)
      return database.translationHistory(id, page, block, translations.currentLanguage())
    })
    handle(CHANNELS.updateBlockTranslation, (_window, args) => {
      const [input] = updateBlockTranslationArgsSchema.parse(args)
      return translations.updateBlockTranslation(input)
    })
    handle(CHANNELS.exportTranslationDocument, async (window, args) => {
      const [input] = exportTranslationDocumentArgsSchema.parse(args)
      const doc = database.getDocument(input.documentId)
      if (!doc) throw new Error('文献不存在，请重新选择文献。')
      const blockCount = input.pages.reduce((sum, page) => sum + page.blocks.length, 0)
      const isPdf = input.format === 'zh-pdf' || input.format === 'bilingual-pdf'
      const safeStem =
        (input.title || doc.displayTitle || 'foliopair-translation')
          .replace(/[\\/:*?"<>|]/g, '_')
          .replace(/\.(md|pdf)$/i, '')
          .slice(0, 80) || 'foliopair-translation'
      const suffix =
        input.format === 'bilingual-md'
          ? '-中英对照'
          : input.format === 'zh-md'
            ? '-中文译文'
            : input.format === 'bilingual-pdf'
              ? '-中英对照排版'
              : '-中文译文排版'
      const ext = isPdf ? 'pdf' : 'md'
      const result = await dialog.showSaveDialog(window, {
        title: isPdf ? '导出译文排版 PDF' : '导出译文 Markdown',
        defaultPath: `${safeStem}${suffix}.${ext}`,
        filters: [
          isPdf
            ? { name: 'PDF 文档', extensions: ['pdf'] }
            : { name: 'Markdown 文档', extensions: ['md'] }
        ]
      })
      if (result.canceled || !result.filePath) {
        return { canceled: true, pageCount: input.pages.length, blockCount }
      }
      if (isPdf) {
        const html = buildTranslationExportHtml(
          input.title,
          input.format === 'bilingual-pdf' ? 'bilingual' : 'zh-only',
          input.pages
        )
        const pdfBuffer = await renderTranslationHtmlToPdfBuffer(html)
        await writeFile(result.filePath, pdfBuffer)
      } else {
        const md = formatTranslationExportMarkdown(
          input.title,
          input.format as 'bilingual-md' | 'zh-md',
          input.pages
        )
        await writeFile(result.filePath, md, 'utf8')
      }
      return {
        canceled: false,
        fileName: basename(result.filePath),
        pageCount: input.pages.length,
        blockCount
      }
    })
    handle(CHANNELS.translatePage, async (_window, args): Promise<TranslationPageResponse> => {
      const [input] = translatePageArgsSchema.parse(args)
      try {
        const result = await translations.translatePage(input, progress => {
          const currentWindow = getWindow()
          if (currentWindow && !currentWindow.isDestroyed()) {
            currentWindow.webContents.send(CHANNELS.translationProgress, progress)
          }
        })
        return { ok: true, result }
      } catch (error) {
        if (!(error instanceof TranslationPageError)) throw error
        return { ok: false, code: error.code, message: error.message }
      }
    })
    handle(CHANNELS.cancelTranslation, (_window, args) => {
      const parsed = cancelTranslationArgsSchema.parse(args)
      translations.cancelPageTranslations(parsed[0])
    })
    handle(CHANNELS.clearDocumentTranslations, (_window, args) => {
      const [documentId] = documentIdArgsSchema.parse(args)
      translations.clearDocumentTranslations(documentId)
    })
    handle(CHANNELS.explainSelection, async (_window, args) => {
      const [input] = explainSelectionArgsSchema.parse(args)
      return translations.explainSelection(input)
    })
    handle(CHANNELS.sendChatMessage, async (_window, args) => {
      const [input] = sendAiChatArgsSchema.parse(args)
      return translations.chat(input, (delta, fullText, citations) => {
        if (!input.requestId) return
        const currentWindow = getWindow()
        if (currentWindow && !currentWindow.isDestroyed()) {
          currentWindow.webContents.send(CHANNELS.aiChatStream, {
            requestId: input.requestId,
            sessionKey: input.sessionKey,
            delta,
            fullText,
            ...(citations && citations.length > 0 ? { citations } : {})
          })
        }
      })
    })
    handle(CHANNELS.runAiSkill, async (_window, args) => {
      const [input] = runAiSkillArgsSchema.parse(args)
      return translations.runAcademicSkill(
        input,
        (delta, fullText, citations) => {
          if (!input.requestId) return
          const currentWindow = getWindow()
          if (currentWindow && !currentWindow.isDestroyed()) {
            currentWindow.webContents.send(CHANNELS.aiChatStream, {
              requestId: input.requestId,
              sessionKey: input.sessionKey,
              delta,
              fullText,
              ...(citations && citations.length > 0 ? { citations } : {})
            })
          }
        },
        literatureSearch
          ? { verifyRelatedPapers: candidates => literatureSearch.verifyRecommendedPapers(candidates) }
          : undefined
      )
    })
    handle(CHANNELS.cancelAiChat, (_window, args) => {
      const parsed = cancelAiChatArgsSchema.parse(args)
      translations.cancelAiTask(parsed[0])
    })
  }

  handle(CHANNELS.listChatMessages, (_window, args) => {
    const [sessionKey] = listChatMessagesArgsSchema.parse(args)
    return database.listChatMessages(sessionKey)
  })
  handle(CHANNELS.upsertDocumentRagChunks, (_window, args) => {
    const [input] = upsertDocumentRagChunksArgsSchema.parse(args)
    const embeddingModel = translations?.getSettings().openai.embeddingModel || null
    return database.upsertDocumentRagChunks(input, embeddingModel)
  })
  handle(CHANNELS.getDocumentRagStatus, (_window, args) => {
    const [documentId] = getDocumentRagStatusArgsSchema.parse(args)
    const embeddingModel = translations?.getSettings().openai.embeddingModel || null
    return database.getDocumentRagStatus(documentId, embeddingModel)
  })
  handle(CHANNELS.clearChatMessages, (_window, args) => {
    const [sessionKey] = clearChatMessagesArgsSchema.parse(args)
    database.clearChatMessages(sessionKey)
  })
  handle(CHANNELS.listCustomAiSkills, (_window, args) => {
    noArgsSchema.parse(args)
    return listCustomAiSkills(database)
  })
  handle(CHANNELS.saveCustomAiSkill, (_window, args) => {
    const [input] = saveCustomAiSkillArgsSchema.parse(args)
    return saveCustomAiSkill(database, input)
  })
  handle(CHANNELS.deleteCustomAiSkill, (_window, args) => {
    const [id] = deleteCustomAiSkillArgsSchema.parse(args)
    return deleteCustomAiSkill(database, id)
  })
}
