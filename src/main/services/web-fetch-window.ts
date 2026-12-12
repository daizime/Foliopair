import {
  app,
  BrowserWindow,
  session,
  WebContentsView,
  type DownloadItem,
  type Event,
  type OnHeadersReceivedListenerDetails,
  type Session,
  type WebContents
} from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import {
  CHANNELS,
  hasControlCharacters,
  MAX_PDF_BYTES,
  type EmbeddedWebTabEvent,
  type EmbeddedWebTabState,
  type EmbeddedWebTabStatus,
  type NavigateWebTabInput,
  type OpenWebFetchWindowInput,
  type OpenWebFetchWindowResult,
  type OpenWebTabInput,
  type SetWebTabBoundsInput,
  type WebPdfSettings,
  type WebTabBounds
} from '../../shared/contracts'
import {
  navigateWebTabInputSchema,
  openWebFetchWindowInputSchema,
  openWebTabInputSchema,
  saveWebPdfSettingsInputSchema,
  setWebTabBoundsInputSchema
} from '../../shared/schemas'
import {
  buildFoliopairBookmarklet,
  WEB_FETCH_EPHEMERAL_PARTITION,
  WEB_FETCH_PARTITION,
  WEB_PDF_SETTINGS_KEY
} from '../../shared/web-pdf'
import type { LibraryDatabase } from './database'
import type { DocumentService } from './document-service'
import { validateExternalHttpsUrl } from './literature-http'

const MAX_CONCURRENT_WEB_TABS = 4

const NON_COOKIE_STORAGES: ReadonlyArray<
  'filesystem' | 'indexdb' | 'localstorage' | 'shadercache' | 'serviceworkers' | 'cachestorage'
> = ['filesystem', 'indexdb', 'localstorage', 'shadercache', 'serviceworkers', 'cachestorage']

export interface WebFetchSessionLike {
  clearCache(): Promise<void>
  clearCodeCaches(options: { urls?: string[] }): Promise<void>
  clearStorageData(options?: {
    origin?: string
    storages?: Array<
      'cookies' | 'filesystem' | 'indexdb' | 'localstorage' | 'shadercache' | 'serviceworkers' | 'cachestorage'
    >
  }): Promise<void>
  clearAuthCache(): Promise<void>
}

/** 清理隔离抓取分区的 HTTP/代码/DOM 缓存；仅当 keepCookies 为 true 时保留登录 Cookie（体积压在数 MB 内）。 */
export async function pruneWebFetchSession(ses: WebFetchSessionLike, keepCookies: boolean): Promise<void> {
  const tasks: Array<Promise<void>> = [
    ses.clearCache(),
    ses.clearCodeCaches({}),
    ses.clearStorageData({ storages: [...NON_COOKIE_STORAGES] })
  ]
  if (!keepCookies) {
    tasks.push(ses.clearStorageData({ storages: ['cookies'] }), ses.clearAuthCache())
  }
  await Promise.all(tasks)
}

/** 将渲染层上报的矩形裁切并取整到主窗口内容区内，避免原生 WebContentsView 越界或负宽高。 */
export function clampWebTabBounds(bounds: WebTabBounds, contentSize: readonly [number, number]): WebTabBounds {
  const maxWidth = Math.max(0, Math.floor(contentSize[0]))
  const maxHeight = Math.max(0, Math.floor(contentSize[1]))
  const x = Math.max(0, Math.min(maxWidth, Math.round(bounds.x)))
  const y = Math.max(0, Math.min(maxHeight, Math.round(bounds.y)))
  const width = Math.max(0, Math.min(maxWidth - x, Math.round(bounds.width)))
  const height = Math.max(0, Math.min(maxHeight - y, Math.round(bounds.height)))
  return { x, y, width, height }
}

function getHeaderValuesCaseInsensitive(
  headers: Record<string, string[]> | undefined,
  targetName: string
): string[] {
  if (!headers) return []
  const lower = targetName.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v
  }
  return []
}

export function shouldForcePdfAttachment(details: {
  resourceType?: string
  statusCode?: number
  responseHeaders?: Record<string, string[]>
}): boolean {
  if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') return false
  if (details.statusCode !== undefined && (details.statusCode < 200 || details.statusCode >= 300)) return false
  const contentTypes = getHeaderValuesCaseInsensitive(details.responseHeaders, 'content-type')
  return contentTypes.some(val => /\bapplication\/(?:x-)?pdf\b/i.test(val))
}

export function rewriteHeadersToAttachment(
  responseHeaders: Record<string, string[]> | undefined
): Record<string, string[]> {
  const next: Record<string, string[]> = {}
  let existingDisposition = ''
  if (responseHeaders) {
    for (const [key, value] of Object.entries(responseHeaders)) {
      if (key.toLowerCase() === 'content-disposition') {
        existingDisposition = value[0] ?? ''
      } else {
        next[key] = value
      }
    }
  }
  const rewritten = existingDisposition
    ? /\binline\b/i.test(existingDisposition)
      ? existingDisposition.replace(/\binline\b/i, 'attachment')
      : /\battachment\b/i.test(existingDisposition)
        ? existingDisposition
        : `attachment; ${existingDisposition}`
    : 'attachment; filename="paper.pdf"'
  next['content-disposition'] = [rewritten]
  return next
}

function deriveSafePdfFilename(rawSuggested?: string, titleHint?: string): string {
  const fromHint = (titleHint ?? '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
  const fromItem = basename((rawSuggested ?? '').trim())
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80)
  const candidate = fromHint || (fromItem && !hasControlCharacters(fromItem) ? fromItem : 'web-paper')
  return extname(candidate).toLowerCase() === '.pdf' ? candidate : `${candidate}.pdf`
}

function deriveDefaultTabTitle(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return parsed.hostname.replace(/^www\./i, '') || '网页验证'
  } catch {
    return '网页验证'
  }
}

interface EmbeddedWebTabEntry {
  id: string
  wcId: number
  view: WebContentsView
  fetchSession: Session
  initialUrl: string
  currentUrl: string
  explicitTitle?: string
  title: string
  temporary: boolean
  folderId?: string | null
  tags?: string[]
  pendingItemId?: string
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
  status: EmbeddedWebTabStatus
  errorMessage?: string
  downloadProgress?: number
  importingDownload: boolean
  downloadItem: DownloadItem | null
  cleanupPartPath: string | null
  destroyed: boolean
  pendingResolvers: Array<{
    resolve: (result: OpenWebFetchWindowResult) => void
    reject: (err: unknown) => void
  }>
}

interface SessionHookRegistry {
  entriesByWcId: Map<number, EmbeddedWebTabEntry>
}

export interface WebFetchWindowServiceOptions {
  database: LibraryDatabase
  documents: DocumentService
  tempLibraryDir: string
  getParentWindow: () => BrowserWindow | null
  allowInsecureTestBase?: string
}

/**
 * 在主窗口阅读区内以沙盒隔离的原生 WebContentsView 承载撞墙/校网验证标签页，
 * 不再拉起独立系统弹窗，同时保持主渲染层零外网直连权限与 PDF 下载流拦截。
 */
export class WebFetchWindowService {
  private readonly database: LibraryDatabase
  private readonly documents: DocumentService
  private readonly tempLibraryDir: string
  private readonly getParentWindow: () => BrowserWindow | null
  private readonly allowInsecureTestBase?: string
  private readonly sessionHooks = new WeakMap<Session, SessionHookRegistry>()
  private readonly tabs = new Map<string, EmbeddedWebTabEntry>()
  private readonly captureImports = new Set<Promise<void>>()
  private persistedCookieRequests = new AbortController()
  private clearingWebSessions: Promise<void> | null = null

  constructor(options: WebFetchWindowServiceOptions) {
    this.database = options.database
    this.documents = options.documents
    this.tempLibraryDir = options.tempLibraryDir
    this.getParentWindow = options.getParentWindow
    this.allowInsecureTestBase = options.allowInsecureTestBase
  }

  getSettings(): WebPdfSettings {
    let persistWebSession = true
    const raw = this.database.getSetting(WEB_PDF_SETTINGS_KEY)
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { persistWebSession?: unknown }
        if (typeof parsed.persistWebSession === 'boolean') {
          persistWebSession = parsed.persistWebSession
        }
      } catch {
        persistWebSession = true
      }
    }
    let protocolRegistered = false
    try {
      protocolRegistered = app.isPackaged ? app.isDefaultProtocolClient('foliopair') : false
    } catch {
      protocolRegistered = false
    }
    return {
      persistWebSession,
      protocolRegistered,
      bookmarkletCode: buildFoliopairBookmarklet()
    }
  }

  async saveSettings(input: { persistWebSession: boolean }): Promise<WebPdfSettings> {
    const validated = saveWebPdfSettingsInputSchema.parse(input)
    this.database.setSetting(WEB_PDF_SETTINGS_KEY, JSON.stringify({ persistWebSession: validated.persistWebSession }))
    if (!validated.persistWebSession) await this.clearPersistedSession()
    return this.getSettings()
  }

  persistedCookieRequestSignal(): AbortSignal {
    return this.getSettings().persistWebSession
      ? this.persistedCookieRequests.signal
      : AbortSignal.abort(new Error('网页登录态复用已关闭。'))
  }

  async clearPersistedSession(): Promise<void> {
    if (this.clearingWebSessions) return this.clearingWebSessions
    this.persistedCookieRequests.abort(new Error('网页登录态正在清理。'))
    this.clearingWebSessions = Promise.resolve().then(async () => {
      await this.closeAllWebTabs()
      const persisted = session.fromPartition(WEB_FETCH_PARTITION)
      await Promise.all([
        pruneWebFetchSession(persisted, false),
        pruneWebFetchSession(session.fromPartition(WEB_FETCH_EPHEMERAL_PARTITION), false)
      ])
      await persisted.cookies.flushStore()
    }).finally(() => {
      this.persistedCookieRequests = new AbortController()
      this.clearingWebSessions = null
    })
    return this.clearingWebSessions
  }

  private toState(entry: EmbeddedWebTabEntry): EmbeddedWebTabState {
    return {
      id: entry.id,
      initialUrl: entry.initialUrl,
      currentUrl: entry.currentUrl,
      title: entry.title,
      temporary: entry.temporary,
      ...(entry.folderId !== undefined ? { folderId: entry.folderId } : {}),
      ...(entry.tags && entry.tags.length > 0 ? { tags: [...entry.tags] } : {}),
      ...(entry.pendingItemId ? { pendingItemId: entry.pendingItemId } : {}),
      canGoBack: entry.canGoBack,
      canGoForward: entry.canGoForward,
      isLoading: entry.isLoading,
      status: entry.status,
      ...(entry.errorMessage ? { errorMessage: entry.errorMessage } : {}),
      ...(entry.downloadProgress !== undefined ? { downloadProgress: entry.downloadProgress } : {})
    }
  }

  private emitEvent(event: EmbeddedWebTabEvent): void {
    const parent = this.getParentWindow()
    if (!parent || parent.isDestroyed() || parent.webContents.isDestroyed()) return
    parent.webContents.send(CHANNELS.webTabEvent, event)
  }

  private emitTabState(entry: EmbeddedWebTabEntry): void {
    if (entry.destroyed) return
    this.emitEvent({ type: 'state', tab: this.toState(entry) })
  }

  private syncNavigationFlags(entry: EmbeddedWebTabEntry): void {
    if (entry.destroyed || entry.view.webContents.isDestroyed()) return
    const nav = entry.view.webContents.navigationHistory
    entry.canGoBack = nav.canGoBack()
    entry.canGoForward = nav.canGoForward()
    const url = entry.view.webContents.getURL()
    if (url) entry.currentUrl = url
  }

  private ensureSessionHooks(fetchSession: Session): SessionHookRegistry {
    const existing = this.sessionHooks.get(fetchSession)
    if (existing) return existing

    const registry: SessionHookRegistry = {
      entriesByWcId: new Map<number, EmbeddedWebTabEntry>()
    }
    this.sessionHooks.set(fetchSession, registry)

    fetchSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    fetchSession.setPermissionCheckHandler(() => false)

    fetchSession.webRequest.onHeadersReceived(
      (
        details: OnHeadersReceivedListenerDetails,
        callback: (response: { responseHeaders?: Record<string, string[]> }) => void
      ) => {
        const entry =
          details.webContentsId !== undefined ? registry.entriesByWcId.get(details.webContentsId) : undefined
        if (entry && !entry.destroyed && shouldForcePdfAttachment(details)) {
          callback({ responseHeaders: rewriteHeadersToAttachment(details.responseHeaders) })
          return
        }
        callback({})
      }
    )

    fetchSession.on('will-download', (_event: Event, item: DownloadItem, webContents: WebContents) => {
      const entry = registry.entriesByWcId.get(webContents.id)
      if (!entry || entry.destroyed || entry.importingDownload) {
        item.cancel()
        return
      }
      this.handleDownload(entry, item)
    })

    return registry
  }

  private handleDownload(entry: EmbeddedWebTabEntry, item: DownloadItem): void {
    const totalBytes = item.getTotalBytes()
    if (totalBytes > MAX_PDF_BYTES) {
      item.cancel()
      entry.status = 'error'
      entry.errorMessage = '目标 PDF 超过 100 MiB 大小限制。'
      this.emitTabState(entry)
      return
    }

    mkdirSync(this.tempLibraryDir, { recursive: true })
    entry.importingDownload = true
    entry.status = 'downloading'
    entry.errorMessage = undefined
    entry.downloadProgress = 0
    this.emitTabState(entry)

    const partPath = join(this.tempLibraryDir, `.webfetch-${randomUUID()}.part`)
    entry.cleanupPartPath = partPath
    item.setSavePath(partPath)
    entry.downloadItem = item

    let lastEmittedPct = 0
    let exceededSizeLimit = false
    item.on('updated', () => {
      const received = item.getReceivedBytes()
      const declared = item.getTotalBytes()
      if (received > MAX_PDF_BYTES || declared > MAX_PDF_BYTES) {
        exceededSizeLimit = true
        item.cancel()
        return
      }
      if (declared > 0) {
        const pct = Math.min(99, Math.floor((received / declared) * 100))
        if (pct - lastEmittedPct >= 5) {
          lastEmittedPct = pct
          entry.downloadProgress = pct
          this.emitTabState(entry)
        }
      }
    })

    item.once('done', (_doneEvent, state) => {
      entry.downloadItem = null
      if (state !== 'completed' || entry.destroyed || exceededSizeLimit) {
        void unlink(partPath).catch(() => {})
        entry.cleanupPartPath = null
        entry.importingDownload = false
        entry.downloadProgress = undefined
        if (!entry.destroyed && (exceededSizeLimit || state !== 'cancelled')) {
          entry.status = 'error'
          entry.errorMessage = exceededSizeLimit
            ? '目标 PDF 超过 100 MiB 大小限制。'
            : '网页 PDF 下载未完成，请重试。'
          this.emitTabState(entry)
        }
        return
      }

      const titleHint = entry.explicitTitle || (entry.title && entry.title !== deriveDefaultTabTitle(entry.initialUrl) ? entry.title : undefined)
      const originalFilename = deriveSafePdfFilename(item.getFilename(), titleHint)
      const capture = this.documents
        .importLocalFileStreaming({
          sourcePath: partPath,
          originalFilename,
          temporary: entry.temporary,
          sourceUrl: entry.initialUrl,
          title: titleHint,
          tags: entry.tags,
          folderId: entry.folderId,
          deleteSource: true
        })
        .then(imported => {
          entry.cleanupPartPath = null
          if (entry.destroyed) return
          const resolvers = entry.pendingResolvers.splice(0)
          for (const itemResolver of resolvers) {
            itemResolver.resolve({ status: imported.status, document: imported.document })
          }
          this.emitEvent({
            type: 'captured',
            tabId: entry.id,
            status: imported.status,
            document: imported.document,
            temporary: entry.temporary,
            ...(entry.pendingItemId ? { pendingItemId: entry.pendingItemId } : {})
          })
          void this.closeWebTabInternal(entry.id, 'captured')
        })
        .catch(err => {
          entry.cleanupPartPath = null
          entry.importingDownload = false
          entry.downloadProgress = undefined
          const message = err instanceof Error ? err.message : 'PDF 校验或导入失败，请重试。'
          if (!entry.destroyed) {
            entry.status = 'error'
            entry.errorMessage = message
            this.emitTabState(entry)
          }
        })
        .finally(() => { this.captureImports.delete(capture) })
      this.captureImports.add(capture)
    })
  }

  async openWebTab(input: OpenWebTabInput): Promise<EmbeddedWebTabState> {
    const validated = openWebTabInputSchema.parse(input)
    if (this.clearingWebSessions) throw new Error('正在清理网页登录态，请稍后重试。')
    const targetUrl = validateExternalHttpsUrl(validated.url, this.allowInsecureTestBase).toString()
    const temporary = validated.temporary ?? true

    for (const existing of this.tabs.values()) {
      if (!existing.destroyed && existing.initialUrl === targetUrl && existing.temporary === temporary &&
          existing.pendingItemId === validated.pendingItemId) {
        if (validated.title && !existing.explicitTitle) {
          existing.explicitTitle = validated.title
          existing.title = validated.title
        }
        this.emitTabState(existing)
        return this.toState(existing)
      }
    }

    if (this.tabs.size >= MAX_CONCURRENT_WEB_TABS) {
      throw new Error(`最多同时打开 ${MAX_CONCURRENT_WEB_TABS} 个内嵌网页标签页，请先关闭其他网页标签。`)
    }

    const parent = this.getParentWindow()
    if (!parent || parent.isDestroyed()) {
      throw new Error('主窗口尚未就绪，无法打开内嵌网页标签页。')
    }

    const { persistWebSession } = this.getSettings()
    const partition = persistWebSession ? WEB_FETCH_PARTITION : WEB_FETCH_EPHEMERAL_PARTITION
    const fetchSession = session.fromPartition(partition)
    const hook = this.ensureSessionHooks(fetchSession)

    mkdirSync(this.tempLibraryDir, { recursive: true })

    const view = new WebContentsView({
      webPreferences: {
        preload: undefined,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        allowRunningInsecureContent: false,
        partition
      }
    })
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    view.setVisible(false)
    parent.contentView.addChildView(view)

    const id = randomUUID()
    const entry: EmbeddedWebTabEntry = {
      id,
      wcId: view.webContents.id,
      view,
      fetchSession,
      initialUrl: targetUrl,
      currentUrl: targetUrl,
      explicitTitle: validated.title?.trim() || undefined,
      title: validated.title?.trim() || deriveDefaultTabTitle(targetUrl),
      temporary,
      folderId: validated.folderId,
      tags: validated.tags,
      pendingItemId: validated.pendingItemId,
      canGoBack: false,
      canGoForward: false,
      isLoading: true,
      status: 'loading',
      importingDownload: false,
      downloadItem: null,
      cleanupPartPath: null,
      destroyed: false,
      pendingResolvers: []
    }

    this.tabs.set(id, entry)
    hook.entriesByWcId.set(entry.wcId, entry)

    const wc = view.webContents
    wc.setWindowOpenHandler(({ url: nextUrl }) => {
      try {
        const safeUrl = validateExternalHttpsUrl(nextUrl, this.allowInsecureTestBase).toString()
        if (!entry.destroyed && !wc.isDestroyed()) {
          // 加载失败由 did-fail-load 上报，避免拒绝的 Promise 冒泡到主进程。
          void wc.loadURL(safeUrl).catch(() => {})
        }
      } catch {
        // 拒绝非 HTTPS 或内网协议弹窗
      }
      return { action: 'deny' }
    })

    const guardNavigation = (event: Event, navUrl: string): void => {
      try {
        validateExternalHttpsUrl(navUrl, this.allowInsecureTestBase)
      } catch {
        event.preventDefault()
      }
    }
    wc.on('will-navigate', guardNavigation)
    wc.on('will-redirect', guardNavigation)
    wc.on('will-attach-webview', event => event.preventDefault())

    wc.on('did-start-loading', () => {
      if (entry.destroyed) return
      entry.isLoading = true
      if (!entry.importingDownload) {
        entry.status = 'loading'
        entry.errorMessage = undefined
      }
      this.syncNavigationFlags(entry)
      this.emitTabState(entry)
    })

    wc.on('did-stop-loading', () => {
      if (entry.destroyed) return
      entry.isLoading = false
      if (!entry.importingDownload && entry.status !== 'error') {
        entry.status = 'ready'
      }
      this.syncNavigationFlags(entry)
      this.emitTabState(entry)
    })

    wc.on('did-navigate', (_event, url) => {
      if (entry.destroyed) return
      entry.currentUrl = url
      this.syncNavigationFlags(entry)
      this.emitTabState(entry)
    })

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      if (entry.destroyed) return
      entry.currentUrl = url
      this.syncNavigationFlags(entry)
      this.emitTabState(entry)
    })

    wc.on('page-title-updated', (_event, pageTitle) => {
      if (entry.destroyed) return
      const clean = pageTitle.trim()
      if (!entry.explicitTitle && clean) {
        entry.title = clean
        this.emitTabState(entry)
      }
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      if (entry.destroyed || !isMainFrame) return
      // ERR_ABORTED (-3) 常在 PDF 下载接管或站点立即重定向时出现，不视为失败
      if (errorCode === -3 || entry.importingDownload) return
      entry.isLoading = false
      entry.status = 'error'
      entry.errorMessage = `网页加载失败（${errorDescription || errorCode}），可点击刷新或改用系统浏览器查看。`
      this.syncNavigationFlags(entry)
      this.emitTabState(entry)
    })

    const initialState = this.toState(entry)
    this.emitTabState(entry)

    void wc.loadURL(targetUrl).catch(err => {
      if (entry.destroyed || entry.importingDownload) return
      const msg = err instanceof Error ? err.message : String(err)
      if (!/ERR_ABORTED/i.test(msg)) {
        entry.isLoading = false
        entry.status = 'error'
        entry.errorMessage = `加载网页失败：${msg}`
        this.emitTabState(entry)
      }
    })

    return initialState
  }

  setWebTabBounds(input: SetWebTabBoundsInput): void {
    const validated = setWebTabBoundsInputSchema.parse(input)
    const parent = this.getParentWindow()
    if (!parent || parent.isDestroyed()) return
    const contentSize = parent.getContentSize() as [number, number]

    for (const entry of this.tabs.values()) {
      if (entry.destroyed) continue
      const shouldShow =
        validated.visible &&
        validated.tabId === entry.id &&
        validated.bounds !== undefined &&
        validated.bounds.width >= 10 &&
        validated.bounds.height >= 10

      if (shouldShow && validated.bounds) {
        const clamped = clampWebTabBounds(validated.bounds, contentSize)
        if (clamped.width >= 10 && clamped.height >= 10) {
          entry.view.setBounds(clamped)
          entry.view.setVisible(true)
          continue
        }
      }
      entry.view.setVisible(false)
      entry.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    }
  }

  navigateWebTab(input: NavigateWebTabInput): void {
    const validated = navigateWebTabInputSchema.parse(input)
    const entry = this.tabs.get(validated.tabId)
    if (!entry || entry.destroyed || entry.view.webContents.isDestroyed()) return
    const wc = entry.view.webContents
    if (validated.action === 'back') {
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    } else if (validated.action === 'forward') {
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    } else if (validated.action === 'reload') {
      entry.errorMessage = undefined
      wc.reload()
    } else if (validated.action === 'stop') {
      wc.stop()
      entry.isLoading = false
      if (!entry.importingDownload) entry.status = 'ready'
      this.emitTabState(entry)
    }
  }

  async closeWebTab(tabId: string): Promise<void> {
    await this.closeWebTabInternal(tabId, 'user')
  }

  private async closeWebTabInternal(tabId: string, reason: 'user' | 'captured' | 'error'): Promise<void> {
    const entry = this.tabs.get(tabId)
    if (!entry || entry.destroyed) return
    entry.destroyed = true
    this.tabs.delete(tabId)

    const hook = this.sessionHooks.get(entry.fetchSession)
    hook?.entriesByWcId.delete(entry.wcId)
    entry.downloadItem?.cancel()

    const parent = this.getParentWindow()
    if (parent && !parent.isDestroyed()) {
      try {
        entry.view.setVisible(false)
        parent.contentView.removeChildView(entry.view)
      } catch {
        // 主窗口已销毁或视图已移除时安全忽略
      }
    }

    try {
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.webContents.close()
      }
    } catch {
      // 忽略销毁过程中的竞态异常
    }

    if (entry.cleanupPartPath) {
      const partPath = entry.cleanupPartPath
      entry.cleanupPartPath = null
      await unlink(partPath).catch(() => {})
    }

    const resolvers = entry.pendingResolvers.splice(0)
    for (const itemResolver of resolvers) {
      itemResolver.resolve({ status: 'canceled' })
    }

    this.emitEvent({ type: 'closed', tabId, reason })

    if (!this.clearingWebSessions && (!hook || hook.entriesByWcId.size === 0)) {
      const { persistWebSession } = this.getSettings()
      await pruneWebFetchSession(entry.fetchSession, persistWebSession).catch(() => {})
    }
  }

  async closeAllWebTabs(): Promise<void> {
    const closing = [...this.tabs.keys()].map(id => this.closeWebTabInternal(id, 'user'))
    await Promise.all([...closing, ...this.captureImports])
  }

  /** 兼容旧 IPC 调用：复用到主窗口内嵌 WebContentsView 标签页，不再拉起独立系统弹窗。 */
  async openFetchWindow(input: OpenWebFetchWindowInput): Promise<OpenWebFetchWindowResult> {
    const validated = openWebFetchWindowInputSchema.parse(input)
    const tab = await this.openWebTab(validated)
    const entry = this.tabs.get(tab.id)
    if (!entry || entry.destroyed) {
      return { status: 'canceled' }
    }
    return new Promise<OpenWebFetchWindowResult>((resolve, reject) => {
      entry.pendingResolvers.push({ resolve, reject })
    })
  }
}
