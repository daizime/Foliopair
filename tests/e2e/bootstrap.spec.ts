import { test, expect } from '@playwright/test'
import { createTestData, launchApp } from './helpers'
test('T01 真实桌面启动、安全隔离与导航阻止', async () => {
  const { app, page } = await launchApp(await createTestData())
  try {
    await expect(page.getByText('Foliopair', { exact: true })).toBeVisible()
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(900, 640)
      win.setSize(980, 720)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth <= 1040)).toBe(true)
    await expect(page.locator('.app-header__brand strong')).toBeHidden()
    await expect(page.locator('.app-header__brand .brand-mark')).toBeInViewport()
    await page.getByRole('button', { name: '命令与本地检索' }).click()
    await expect(page.getByLabel('查找命令和文献')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('查找命令和文献')).toBeHidden()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await expect(page.getByText('Foliopair', { exact: true })).toBeVisible()
    await expect(page.getByTestId('empty-reader-stage')).toContainText('Foliopair 双栏对照阅读工作台')
    expect(await page.evaluate(() => typeof (globalThis as Record<string, unknown>).require)).toBe('undefined')
    expect(await page.evaluate(() => Object.keys(window.paperflow).sort())).toEqual([
      'applyApplicationUpdate',
      'cancelAiChat',
      'cancelQuickTranslate',
      'cancelTranslation',
      'checkApplicationUpdate',
      'clearChatMessages',
      'clearDocumentTranslations',
      'clearTemporaryDocuments',
      'clearWebFetchSession',
      'closeWebTab',
      'confirmLibraryLoaded',
      'consumePendingProtocolOpen',
      'copyImageDataUrl',
      'copyText',
      'createAnnotation',
      'createFolder',
      'deleteAnnotation',
      'deleteCustomAiSkill',
      'deleteDocument',
      'deleteFolder',
      'deleteResearchBook',
      'detectLocalAiClients',
      'enrichCitationMetadata',
      'explainSelection',
      'exportAnnotationsMarkdown',
      'exportBackup',
      'exportFolderBibtex',
      'exportFolderPdfs',
      'exportMarkdownContent',
      'exportResearchBook',
      'exportSlideDeckPptx',
      'exportTranslationDocument',
      'getApplicationStorage',
      'getDocumentRagStatus',
      'getDocumentTranslationScope',
      'getOriginalIndex',
      'getPageTranslations',
      'getProviderBalance',
      'getQuickTranslateSettings',
      'getReaderState',
      'getResearchProfile',
      'getTranslationSettings',
      'getUsageSummary',
      'getWebPdfSettings',
      'importBackup',
      'importFolder',
      'importLiteraturePdf',
      'importPdf',
      'importPdfBytes',
      'indexOriginalPages',
      'listAnnotations',
      'listChatMessages',
      'listCustomAiSkills',
      'listDocumentTranslations',
      'listDocuments',
      'listFolders',
      'listLibraryActivity',
      'listReaderProgress',
      'listResearchBooks',
      'listTemporaryDocuments',
      'listTrash',
      'loadResearchBook',
      'moveApplicationStorage',
      'navigateWebTab',
      'onAiChatStream',
      'onProtocolOpenUrl',
      'onTranslationProgress',
      'onWebTabEvent',
      'openApplicationStorage',
      'openExternalUrl',
      'openWebFetchWindow',
      'openWebPdf',
      'openWebTab',
      'pickCliExecutable',
      'promoteTemporaryDocument',
      'purgeDocument',
      'quickTranslate',
      'readPdfBytes',
      'renameDocument',
      'resetLibrary',
      'resetUsageStats',
      'restoreDocument',
      'runAiSkill',
      'saveCustomAiSkill',
      'saveQuickTranslateSettings',
      'saveReaderState',
      'saveResearchBook',
      'saveResearchProfile',
      'saveTranslationSettings',
      'saveUsagePreferences',
      'saveWebPdfSettings',
      'searchLibrary',
      'searchLiterature',
      'sendChatMessage',
      'setWebTabBounds',
      'setWindowTheme',
      'summarizeLiteratureAbstract',
      'testTranslationConnection',
      'translatePage',
      'translationHistory',
      'updateAnnotation',
      'updateBlockTranslation',
      'updateDocumentMeta',
      'updateFolder',
      'updatePageCount',
      'upsertDocumentRagChunks'
    ])
    const preferences = await app.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences())
    expect(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox'))).toBe(false)
    expect(preferences).toMatchObject({ sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true })
    await page.evaluate(() => { window.open('https://example.com'); window.location.href = 'https://example.com' })
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL())).toBe('app://bundle/index.html')
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('document.body.innerText'))).toContain('Foliopair 双栏对照阅读工作台')
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  } finally { await app.close() }
})
