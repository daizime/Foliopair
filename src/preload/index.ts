import { contextBridge, ipcRenderer } from 'electron'
import {
  CHANNELS,
  type AiChatStreamEvent,
  type EmbeddedWebTabEvent,
  type PaperFlowAPI,
  type ProtocolOpenUrlEvent,
  type TranslatePageInput,
  type TranslatePageResult,
  type TranslationProgressEvent
} from '../shared/contracts'
import { unwrapTranslation, type TranslationPageResponse } from '../shared/translation-failure'

// 旧调用仍返回译文或抛错。需要按错误码控制队列的调用者接收可序列化的结果。
function translatePage(input: TranslatePageInput): Promise<TranslatePageResult>
function translatePage(input: TranslatePageInput, mode: 'outcome'): Promise<TranslationPageResponse>
async function translatePage(input: TranslatePageInput, mode?: 'outcome') {
  const response: TranslationPageResponse = await ipcRenderer.invoke(CHANNELS.translatePage, input)
  return mode === 'outcome' ? response : unwrapTranslation(response)
}

const api: PaperFlowAPI = {
  importPdf: () => ipcRenderer.invoke(CHANNELS.importPdf),
  importPdfBytes: input => ipcRenderer.invoke(CHANNELS.importPdfBytes, input),
  listDocuments: () => ipcRenderer.invoke(CHANNELS.listDocuments),
  readPdfBytes: id => ipcRenderer.invoke(CHANNELS.readPdfBytes, id),
  updatePageCount: (id, count) => ipcRenderer.invoke(CHANNELS.updatePageCount, id, count),
  renameDocument: (id, displayTitle) => ipcRenderer.invoke(CHANNELS.renameDocument, id, displayTitle),
  updateDocumentMeta: input => ipcRenderer.invoke(CHANNELS.updateDocumentMeta, input),
  deleteDocument: (id, temporaryOnly = false) => ipcRenderer.invoke(CHANNELS.deleteDocument, id, temporaryOnly),
  listTrash: () => ipcRenderer.invoke(CHANNELS.listTrash),
  restoreDocument: id => ipcRenderer.invoke(CHANNELS.restoreDocument, id),
  purgeDocument: id => ipcRenderer.invoke(CHANNELS.purgeDocument, id),
  resetLibrary: () => ipcRenderer.invoke(CHANNELS.resetLibrary),
  listFolders: () => ipcRenderer.invoke(CHANNELS.listFolders),
  createFolder: input => ipcRenderer.invoke(CHANNELS.createFolder, input),
  updateFolder: input => ipcRenderer.invoke(CHANNELS.updateFolder, input),
  deleteFolder: folderId => ipcRenderer.invoke(CHANNELS.deleteFolder, folderId),
  importFolder: input => ipcRenderer.invoke(CHANNELS.importFolder, ...(input ? [input] : [])),
  getReaderState: id => ipcRenderer.invoke(CHANNELS.getReaderState, id),
  saveReaderState: state => ipcRenderer.invoke(CHANNELS.saveReaderState, state),
  listReaderProgress: () => ipcRenderer.invoke(CHANNELS.listReaderProgress),
  searchLibrary: (query, scope) => scope === undefined
    ? ipcRenderer.invoke(CHANNELS.searchLibrary, query)
    : ipcRenderer.invoke(CHANNELS.searchLibrary, query, scope),
  getOriginalIndex: id => ipcRenderer.invoke(CHANNELS.getOriginalIndex, id),
  indexOriginalPages: input => ipcRenderer.invoke(CHANNELS.indexOriginalPages, input),
  getTranslationSettings: () => ipcRenderer.invoke(CHANNELS.getTranslationSettings),
  saveTranslationSettings: input => ipcRenderer.invoke(CHANNELS.saveTranslationSettings, input),
  getDocumentTranslationScope: documentId => ipcRenderer.invoke(CHANNELS.getDocumentTranslationScope, documentId),
  detectLocalAiClients: () => ipcRenderer.invoke(CHANNELS.detectLocalAiClients),
  pickCliExecutable: () => ipcRenderer.invoke(CHANNELS.pickCliExecutable),
  testTranslationConnection: draft =>
    ipcRenderer.invoke(CHANNELS.testTranslationConnection, ...(draft ? [draft] : [])),
  getProviderBalance: draft =>
    ipcRenderer.invoke(CHANNELS.getProviderBalance, ...(draft ? [draft] : [])),
  getUsageSummary: () => ipcRenderer.invoke(CHANNELS.getUsageSummary),
  saveUsagePreferences: input => ipcRenderer.invoke(CHANNELS.saveUsagePreferences, input),
  resetUsageStats: scope =>
    ipcRenderer.invoke(CHANNELS.resetUsageStats, ...(scope ? [scope] : [])),
  getPageTranslations: (documentId, pageNumber) => ipcRenderer.invoke(CHANNELS.getPageTranslations, documentId, pageNumber),
  listDocumentTranslations: documentId => ipcRenderer.invoke(CHANNELS.listDocumentTranslations, documentId),
  translatePage,
  listLibraryActivity: () => ipcRenderer.invoke(CHANNELS.listLibraryActivity),
  translationHistory: (id, page, block) => ipcRenderer.invoke(CHANNELS.translationHistory, id, page, block),
  updateBlockTranslation: input => ipcRenderer.invoke(CHANNELS.updateBlockTranslation, input),
  exportTranslationDocument: input => ipcRenderer.invoke(CHANNELS.exportTranslationDocument, input),
  onTranslationProgress: listener => {
    const handler = (_event: unknown, payload: TranslationProgressEvent): void => {
      listener(payload)
    }
    ipcRenderer.on(CHANNELS.translationProgress, handler)
    return () => {
      ipcRenderer.removeListener(CHANNELS.translationProgress, handler)
    }
  },
  cancelTranslation: documentId => ipcRenderer.invoke(CHANNELS.cancelTranslation, documentId),
  clearDocumentTranslations: documentId => ipcRenderer.invoke(CHANNELS.clearDocumentTranslations, documentId),
  explainSelection: input => ipcRenderer.invoke(CHANNELS.explainSelection, input),
  listChatMessages: sessionKey => ipcRenderer.invoke(CHANNELS.listChatMessages, sessionKey),
  sendChatMessage: input => ipcRenderer.invoke(CHANNELS.sendChatMessage, input),
  upsertDocumentRagChunks: input => ipcRenderer.invoke(CHANNELS.upsertDocumentRagChunks, input),
  getDocumentRagStatus: documentId => ipcRenderer.invoke(CHANNELS.getDocumentRagStatus, documentId),
  runAiSkill: input => ipcRenderer.invoke(CHANNELS.runAiSkill, input),
  listCustomAiSkills: () => ipcRenderer.invoke(CHANNELS.listCustomAiSkills),
  saveCustomAiSkill: input => ipcRenderer.invoke(CHANNELS.saveCustomAiSkill, input),
  deleteCustomAiSkill: id => ipcRenderer.invoke(CHANNELS.deleteCustomAiSkill, id),
  onAiChatStream: listener => {
    const handler = (_event: unknown, payload: AiChatStreamEvent): void => {
      listener(payload)
    }
    ipcRenderer.on(CHANNELS.aiChatStream, handler)
    return () => {
      ipcRenderer.removeListener(CHANNELS.aiChatStream, handler)
    }
  },
  cancelAiChat: requestId => ipcRenderer.invoke(CHANNELS.cancelAiChat, ...(requestId ? [requestId] : [])),
  clearChatMessages: sessionKey => ipcRenderer.invoke(CHANNELS.clearChatMessages, sessionKey),
  exportSlideDeckPptx: deck => ipcRenderer.invoke(CHANNELS.exportSlideDeckPptx, deck),
  listResearchBooks: () => ipcRenderer.invoke(CHANNELS.listResearchBooks),
  loadResearchBook: id => ipcRenderer.invoke(CHANNELS.loadResearchBook, id),
  saveResearchBook: book => ipcRenderer.invoke(CHANNELS.saveResearchBook, book),
  deleteResearchBook: (id, revision) => ipcRenderer.invoke(CHANNELS.deleteResearchBook, id, revision),
  exportResearchBook: (id, revision, format) => ipcRenderer.invoke(CHANNELS.exportResearchBook, id, revision, format),
  exportMarkdownContent: (suggestedName, markdown) =>
    ipcRenderer.invoke(CHANNELS.exportMarkdownContent, suggestedName, markdown),
  searchLiterature: input => ipcRenderer.invoke(CHANNELS.searchLiterature, input),
  importLiteraturePdf: input => ipcRenderer.invoke(CHANNELS.importLiteraturePdf, input),
  openWebPdf: input => ipcRenderer.invoke(CHANNELS.openWebPdf, input),
  openWebFetchWindow: input => ipcRenderer.invoke(CHANNELS.openWebFetchWindow, input),
  openWebTab: input => ipcRenderer.invoke(CHANNELS.openWebTab, input),
  setWebTabBounds: input => ipcRenderer.invoke(CHANNELS.setWebTabBounds, input),
  navigateWebTab: input => ipcRenderer.invoke(CHANNELS.navigateWebTab, input),
  closeWebTab: tabId => ipcRenderer.invoke(CHANNELS.closeWebTab, tabId),
  onWebTabEvent: listener => {
    const handler = (_event: unknown, payload: EmbeddedWebTabEvent): void => {
      listener(payload)
    }
    ipcRenderer.on(CHANNELS.webTabEvent, handler)
    return () => {
      ipcRenderer.removeListener(CHANNELS.webTabEvent, handler)
    }
  },
  listTemporaryDocuments: () => ipcRenderer.invoke(CHANNELS.listTemporaryDocuments),
  promoteTemporaryDocument: input => ipcRenderer.invoke(CHANNELS.promoteTemporaryDocument, input),
  clearTemporaryDocuments: () => ipcRenderer.invoke(CHANNELS.clearTemporaryDocuments),
  getWebPdfSettings: () => ipcRenderer.invoke(CHANNELS.getWebPdfSettings),
  saveWebPdfSettings: input => ipcRenderer.invoke(CHANNELS.saveWebPdfSettings, input),
  clearWebFetchSession: () => ipcRenderer.invoke(CHANNELS.clearWebFetchSession),
  consumePendingProtocolOpen: () => ipcRenderer.invoke(CHANNELS.consumePendingProtocolOpen),
  onProtocolOpenUrl: listener => {
    const handler = (_event: unknown, payload: ProtocolOpenUrlEvent): void => {
      listener(payload)
    }
    ipcRenderer.on(CHANNELS.protocolOpenUrl, handler)
    return () => {
      ipcRenderer.removeListener(CHANNELS.protocolOpenUrl, handler)
    }
  },
  summarizeLiteratureAbstract: input => ipcRenderer.invoke(CHANNELS.summarizeLiteratureAbstract, input),
  enrichCitationMetadata: input => ipcRenderer.invoke(CHANNELS.enrichCitationMetadata, input),
  exportFolderBibtex: input => ipcRenderer.invoke(CHANNELS.exportFolderBibtex, input),
  openExternalUrl: url => ipcRenderer.invoke(CHANNELS.openExternalUrl, url),
  listAnnotations: documentId => ipcRenderer.invoke(CHANNELS.listAnnotations, documentId),
  createAnnotation: input => ipcRenderer.invoke(CHANNELS.createAnnotation, input),
  updateAnnotation: input => ipcRenderer.invoke(CHANNELS.updateAnnotation, input),
  deleteAnnotation: annotationId => ipcRenderer.invoke(CHANNELS.deleteAnnotation, annotationId),
  exportAnnotationsMarkdown: documentId => ipcRenderer.invoke(CHANNELS.exportAnnotationsMarkdown, documentId),
  exportBackup: (includeResearch = false) => ipcRenderer.invoke(CHANNELS.exportBackup, includeResearch),
  importBackup: () => ipcRenderer.invoke(CHANNELS.importBackup),
  exportFolderPdfs: input => ipcRenderer.invoke(CHANNELS.exportFolderPdfs, input),
  copyText: text => ipcRenderer.invoke(CHANNELS.copyText, text),
  copyImageDataUrl: dataUrl => ipcRenderer.invoke(CHANNELS.copyImageDataUrl, dataUrl),
  getResearchProfile: () => ipcRenderer.invoke(CHANNELS.getResearchProfile),
  saveResearchProfile: input => ipcRenderer.invoke(CHANNELS.saveResearchProfile, input),
  setWindowTheme: theme => ipcRenderer.invoke(CHANNELS.setWindowTheme, theme),
  getApplicationStorage: () => ipcRenderer.invoke(CHANNELS.getApplicationStorage),
  openApplicationStorage: () => ipcRenderer.invoke(CHANNELS.openApplicationStorage),
  moveApplicationStorage: () => ipcRenderer.invoke(CHANNELS.moveApplicationStorage),
  confirmLibraryLoaded: () => ipcRenderer.invoke(CHANNELS.confirmLibraryLoaded),
  checkApplicationUpdate: () => ipcRenderer.invoke(CHANNELS.checkApplicationUpdate),
  applyApplicationUpdate: () => ipcRenderer.invoke(CHANNELS.applyApplicationUpdate),
  getQuickTranslateSettings: () => ipcRenderer.invoke(CHANNELS.getQuickTranslateSettings),
  saveQuickTranslateSettings: input => ipcRenderer.invoke(CHANNELS.saveQuickTranslateSettings, input),
  quickTranslate: input => ipcRenderer.invoke(CHANNELS.quickTranslate, input),
  cancelQuickTranslate: requestId =>
    ipcRenderer.invoke(CHANNELS.cancelQuickTranslate, ...(requestId ? [requestId] : []))
}
contextBridge.exposeInMainWorld('paperflow', Object.freeze(api))
