import { app, BrowserWindow, dialog, net, safeStorage, session, shell, type Session } from 'electron'
import { spawn } from 'node:child_process'
import { registerAppScheme, installAppProtocol } from './services/app-protocol'
import { WINDOW_THEME_SETTING_KEY, createWindow, installSessionSecurity, normalizeReadingTheme } from './window'
import { existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { CHANNELS, type ProtocolOpenUrlEvent } from '../shared/contracts'
import { WEB_FETCH_PARTITION } from '../shared/web-pdf'
import { BackupService } from './services/backup-service'
import { LibraryDatabase } from './services/database'
import { DocumentService } from './services/document-service'
import {
  configureLiteratureProxyTransport,
  isDirectProxyRule,
  validateChromiumLiteratureDestination
} from './services/literature-http'
import { LiteratureSearchService } from './services/literature-search-service'
import { validatePdfInSandbox } from './services/pdf-validation'
import { extractProtocolUrlFromArgv, parseFoliopairProtocolUrl } from './services/protocol-handler'
import { TranslationService } from './services/translation-service'
import { DataDirectory, libraryDatabasePath } from './services/data-directory'
import { ApplicationUpdates, type UpdatePackage } from './services/application-updates'
import { WebFetchWindowService } from './services/web-fetch-window'
import { WebPdfService } from './services/web-pdf-service'
import { registerIpc } from './ipc'

registerAppScheme()
app.setName('Foliopair')
app.setAppUserModelId('org.paperflow.desktop')
let database: LibraryDatabase | undefined
let documentsService: DocumentService | undefined
let translationService: TranslationService | undefined
let webFetchWindowServiceRef: WebFetchWindowService | undefined
let mainWindow: BrowserWindow | null = null
let quitting = false
let installerToLaunch: string | undefined
let movingDirectory = false
const testLitBase = process.env.PAPERFLOW_TEST_LITERATURE_BASE?.trim()
let pendingProtocolOpen: ProtocolOpenUrlEvent | null = extractProtocolUrlFromArgv(process.argv, testLitBase)

function deliverProtocolOpen(event: ProtocolOpenUrlEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    mainWindow.webContents.send(CHANNELS.protocolOpenUrl, event)
    pendingProtocolOpen = null
    return
  }
  pendingProtocolOpen = event
}

app.on('open-url', (event, rawUrl) => {
  event.preventDefault()
  const parsed = parseFoliopairProtocolUrl(rawUrl, testLitBase)
  if (parsed) deliverProtocolOpen(parsed)
})

app.on('before-quit', () => {
  quitting = true
  void webFetchWindowServiceRef?.closeAllWebTabs().catch(() => {})
  translationService?.cancelAll()
})
app.on('will-quit', event => {
  translationService?.cancelAll()
  if (movingDirectory) session.defaultSession.flushStorageData()
  try {
    documentsService?.cleanupTemporaryDocumentsSync()
  } catch {
    // 忽略退出前临时阅览清理异常
  }
  database?.close()
  if (!installerToLaunch) return
  event.preventDefault()
  const installer = installerToLaunch
  installerToLaunch = undefined
  const child = spawn(installer, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true })
  child.once('spawn', () => {
    child.unref()
    app.exit()
  })
  child.once('error', () => {
    void rm(installer, { force: true }).catch(() => {}).finally(() => {
      dialog.showErrorBox('Foliopair 更新失败', '无法启动新版安装包。请重新打开 Foliopair 后重试。')
      app.exit(1)
    })
  })
})
app.on('second-instance', (_event, argv) => {
  if (mainWindow?.isMinimized()) mainWindow.restore()
  mainWindow?.focus()
  const parsed = extractProtocolUrlFromArgv(argv, testLitBase)
  if (parsed) deliverProtocolOpen(parsed)
})

function toWebHeaders(raw: Record<string, string | string[]>): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value === 'string') headers.set(name, value)
    else if (Array.isArray(value)) for (const entry of value) headers.append(name, entry)
  }
  return headers
}

function sendElectronProxyRequest(
  proxySession: Session,
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  options?: { includeCredentials?: boolean }
): Promise<Response> {
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('请求已取消。'))
  }
  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let abortStream: (() => void) | null = null

    const req = net.request({
      method: 'GET',
      url: url.toString(),
      session: proxySession,
      headers,
      redirect: 'manual',
      credentials: options?.includeCredentials ? 'include' : 'omit',
      cache: 'no-store'
    })

    const onAbort = (): void => {
      req.abort()
      if (abortStream) {
        abortStream()
      } else if (!settled) {
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(signal.reason instanceof Error ? signal.reason : new Error('请求已取消。'))
      }
    }
    signal.addEventListener('abort', onAbort, { once: true })

    req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      const resHeaders = toWebHeaders(responseHeaders)
      resHeaders.set('location', redirectUrl)
      resolve(new Response(null, { status: statusCode, headers: resHeaders }))
    })

    req.on('response', response => {
      if (settled) return
      settled = true
      const resHeaders = toWebHeaders(response.headers)
      const encoding = resHeaders.get('content-encoding')?.trim().toLowerCase()
      if (encoding && encoding !== 'identity') {
        resHeaders.delete('content-encoding')
        resHeaders.delete('content-length')
      }
      if ([204, 205, 304].includes(response.statusCode)) {
        signal.removeEventListener('abort', onAbort)
        resolve(new Response(null, { status: response.statusCode, headers: resHeaders }))
        return
      }

      let closed = false
      const finishCleanup = (): void => {
        signal.removeEventListener('abort', onAbort)
        abortStream = null
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          abortStream = () => {
            if (closed) return
            closed = true
            finishCleanup()
            controller.error(signal.reason instanceof Error ? signal.reason : new Error('请求已取消。'))
          }
          response.on('data', (chunk: Buffer) => {
            if (!closed && chunk.byteLength > 0) {
              controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
            }
          })
          response.once('end', () => {
            if (closed) return
            closed = true
            finishCleanup()
            controller.close()
          })
          response.once('error', err => {
            if (closed) return
            closed = true
            finishCleanup()
            controller.error(err)
          })
          response.once('aborted', () => {
            if (closed) return
            closed = true
            finishCleanup()
            controller.error(new Error('远端连接意外中断。'))
          })
        },
        cancel() {
          if (closed) return
          closed = true
          finishCleanup()
          req.abort()
        }
      })

      resolve(new Response(body, { status: response.statusCode, headers: resHeaders }))
    })

    req.on('error', err => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })

    req.end()
  })
}

async function start(): Promise<void> {
  // 显式目录为便携启动和隔离测试保留，不读写默认用户的数据目录配置。
  const override = app.commandLine.getSwitchValue('user-data-dir')
  const testHome = !app.isPackaged ? process.env.FOLIOPAIR_TEST_STORAGE_HOME : undefined
  const appData = testHome ?? app.getPath('appData')
  const control = testHome || process.platform !== 'win32'
    ? join(appData, 'Foliopair-control')
    : join(process.env.LOCALAPPDATA || join(dirname(appData), 'Local'), 'Foliopair')
  const lockDirectory = override || control
  if (!isAbsolute(lockDirectory)) throw new Error('用户数据目录必须为绝对路径。')
  mkdirSync(lockDirectory, { recursive: true, mode: 0o700 })
  app.setPath('userData', lockDirectory)
  // 绑定固定的配置目录，迁移前后都由同一个实例负责。
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  if (app.isPackaged && !override) {
    app.setAsDefaultProtocolClient('foliopair')
  }
  const data = new DataDirectory(
    realpathSync(lockDirectory), join(appData, 'Foliopair'), join(appData, 'PaperFlow'), realpathSync(dirname(app.getPath('exe')))
  )
  const startup = override ? { directory: realpathSync(override), notice: undefined } : data.prepareStartup()
  const userData = startup.directory
  app.setPath('userData', userData)
  app.setPath('sessionData', userData)

  const installation = dirname(app.getPath('exe'))
  let updatePackage: UpdatePackage | undefined
  if (app.isPackaged && !override && process.arch === 'x64') {
    if (process.platform === 'win32') updatePackage = 'win-x64-setup.exe'
    if (process.platform === 'linux') {
      updatePackage = ['/opt/Foliopair', '/opt/PaperFlow'].includes(installation) ? 'linux-x64.deb' : 'linux-x64.tar.gz'
    }
  }
  const canInstallUpdate = updatePackage === 'win-x64-setup.exe' && existsSync(join(installation, 'Uninstall Foliopair.exe'))
  const updates = new ApplicationUpdates(app.getVersion(), updatePackage, canInstallUpdate)
  const installer = join(control, 'update-installer.exe')
  let updating = false
  function cleanInstaller(attempts: number): void {
    if (!canInstallUpdate || updating || quitting) return
    void rm(installer, { force: true }).catch(() => {
      if (attempts > 0) setTimeout(() => cleanInstaller(attempts - 1), 800).unref()
    })
  }
  // 更新器可能仍在退出，新版只清理这一个临时安装包。
  cleanInstaller(15)

  await app.whenReady()
  installAppProtocol()
  installSessionSecurity()
  const literatureProxySession = session.fromPartition('foliopair-literature-proxy')
  literatureProxySession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  literatureProxySession.setPermissionCheckHandler(() => false)
  configureLiteratureProxyTransport({
    hasSystemProxy: async url => {
      const rule = await literatureProxySession.resolveProxy(url.toString())
      return !isDirectProxyRule(rule)
    },
    fetchThroughProxy: async (url, headers, signal) => {
      const rule = await literatureProxySession.resolveProxy(url.toString())
      if (isDirectProxyRule(rule)) return null
      await validateChromiumLiteratureDestination(url, rule)
      return sendElectronProxyRequest(literatureProxySession, url, headers, signal)
    }
  })
  const filename = libraryDatabasePath(userData)
  const libraryDirectory = join(userData, 'library')
  const tempLibraryDirectory = join(userData, 'temp-library')
  if (!existsSync(filename) && existsSync(libraryDirectory) && readdirSync(libraryDirectory).length > 0) {
    throw new Error('数据目录内已有文献，但没有文献数据库。请检查数据目录。')
  }
  database = new LibraryDatabase(filename)
  const documents = new DocumentService(database, libraryDirectory, validatePdfInSandbox, tempLibraryDirectory)
  documentsService = documents
  translationService = new TranslationService({
    database,
    safeStorage,
    authorizeCli: async request => {
      const window = mainWindow
      if (!window || window.isDestroyed()) return false
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        title: '授权本机 AI 程序',
        message: '确认允许 Foliopair 以你的系统账号运行此程序',
        detail: [
          `程序：${request.resolvedExecutable}`,
          `参数：${request.args.map(argument => JSON.stringify(argument)).join(' ') || '无'}`,
          `最长运行时间：${request.timeoutSec} 秒`,
          '',
          '授权后，这个程序及以上参数可用于连接测试、翻译和其他 AI 功能。'
        ].join('\n'),
        buttons: ['取消', '授权此程序和参数'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
      return response === 1 && !window.isDestroyed()
    }
  })
  const backupService = new BackupService(database, documents)
  const literatureSearch = new LiteratureSearchService({
    database,
    documents,
    translations: translationService,
    ...(testLitBase
      ? {
          openAlexBaseUrl: `${testLitBase.replace(/\/+$/, '')}/openalex`,
          arxivBaseUrl: `${testLitBase.replace(/\/+$/, '')}/arxiv`,
          allowInsecureTestBase: testLitBase
        }
      : {})
  })
  const webFetchWindowService = new WebFetchWindowService({
    database,
    documents,
    tempLibraryDir: tempLibraryDirectory,
    getParentWindow: () => mainWindow,
    ...(testLitBase ? { allowInsecureTestBase: testLitBase } : {})
  })
  webFetchWindowServiceRef = webFetchWindowService
  const persistedWebFetchSession = session.fromPartition(WEB_FETCH_PARTITION)
  const webPdfService = new WebPdfService({
    documents,
    cookieFetch: {
      hasPersistedCookies: async url => {
        const sessionSignal = webFetchWindowService.persistedCookieRequestSignal()
        if (sessionSignal.aborted) return false
        const cookies = await persistedWebFetchSession.cookies.get({ url: url.toString() })
        return !sessionSignal.aborted && cookies.length > 0
      },
      fetchWithCookies: async (url, headers, signal) => {
        const requestSignal = AbortSignal.any([signal, webFetchWindowService.persistedCookieRequestSignal()])
        requestSignal.throwIfAborted()
        const rule = await persistedWebFetchSession.resolveProxy(url.toString())
        await validateChromiumLiteratureDestination(url, rule, testLitBase)
        return sendElectronProxyRequest(persistedWebFetchSession, url, headers, requestSignal, { includeCredentials: true })
      },
      getUserAgent: () => persistedWebFetchSession.getUserAgent()
    },
    ...(testLitBase
      ? {
          openAlexBaseUrl: `${testLitBase.replace(/\/+$/, '')}/openalex`,
          allowInsecureTestBase: testLitBase
        }
      : {})
  })
  await documents.cleanupTemporaryDocuments()
  await documents.cleanupOrphanFiles()
  let pickingDirectory = false
  let restarting = false
  let startupNotice = startup.notice
  registerIpc(() => mainWindow, database, documents, translationService, backupService, literatureSearch, {
    storage: { directory: userData, canMove: !override },
    async moveStorage(window) {
      if (override || pickingDirectory || restarting || updating || quitting) return false
      pickingDirectory = true
      try {
        const result = await dialog.showOpenDialog(window, {
          title: '选择文献库的新目录（选择空文件夹）',
          defaultPath: dirname(userData),
          buttonLabel: '迁移并重启',
          properties: ['openDirectory', 'createDirectory']
        })
        if (result.canceled || !result.filePaths[0] || window.isDestroyed() || quitting) return false
        await documents.cleanupTemporaryDocuments()
        data.requestMove(userData, result.filePaths[0])
        restarting = true
        movingDirectory = true
        setImmediate(() => {
          app.relaunch()
          app.quit()
        })
        return true
      } finally {
        pickingDirectory = false
      }
    },
    confirmLibraryLoaded() {
      const notice = startupNotice ?? data.finishMove() ?? null
      startupNotice = undefined
      return notice
    },
    checkUpdate: () => updates.check(),
    async applyUpdate() {
      if (updating || pickingDirectory || restarting || quitting) throw new Error('当前有操作正在进行，请稍后重试。')
      const url = updates.downloadUrl
      if (!url) throw new Error('请先检查更新。')
      if (!canInstallUpdate) {
        await shell.openExternal(url)
        return 'opened'
      }
      updating = true
      try {
        await rm(installer, { force: true })
        await updates.downloadInstaller(installer)
        installerToLaunch = installer
        restarting = true
        setImmediate(() => app.quit())
        return 'installing'
      } finally {
        updating = false
      }
    },
    consumePendingProtocolOpen() {
      const pending = pendingProtocolOpen
      pendingProtocolOpen = null
      return pending
    }
  }, webPdfService ? {
    openFromUrl: (input, signal) => webPdfService.openFromUrl(input, signal),
    openFetchWindow: input => webFetchWindowService.openFetchWindow(input),
    openWebTab: input => webFetchWindowService.openWebTab(input),
    setWebTabBounds: input => webFetchWindowService.setWebTabBounds(input),
    navigateWebTab: input => webFetchWindowService.navigateWebTab(input),
    closeWebTab: tabId => webFetchWindowService.closeWebTab(tabId),
    closeAllWebTabs: () => webFetchWindowService.closeAllWebTabs(),
    getSettings: () => webFetchWindowService.getSettings(),
    saveSettings: input => webFetchWindowService.saveSettings(input),
    clearPersistedSession: () => webFetchWindowService.clearPersistedSession()
  } : undefined)
  const remember = (window: BrowserWindow): void => {
    mainWindow = window
    window.on('closed', () => {
      void webFetchWindowService.closeAllWebTabs().catch(() => {})
      mainWindow = null
    })
  }
  const readInitialTheme = (): ReturnType<typeof normalizeReadingTheme> =>
    normalizeReadingTheme(database?.getSetting(WINDOW_THEME_SETTING_KEY))
  await createWindow(remember, readInitialTheme())
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow(remember, readInitialTheme())
  })
}

void start().catch((error: unknown) => {
  if (quitting) return
  dialog.showErrorBox('Foliopair 启动失败', error instanceof Error ? error.message : String(error))
  app.quit()
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
