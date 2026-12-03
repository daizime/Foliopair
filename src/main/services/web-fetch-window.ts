import { app, BrowserWindow, session, type DownloadItem, type Event, type OnHeadersReceivedListenerDetails, type Session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import {
  hasControlCharacters,
  MAX_PDF_BYTES,
  type OpenWebFetchWindowInput,
  type OpenWebFetchWindowResult,
  type WebPdfSettings
} from '../../shared/contracts'
import { openWebFetchWindowInputSchema, saveWebPdfSettingsInputSchema } from '../../shared/schemas'
import { buildFoliopairBookmarklet, WEB_FETCH_EPHEMERAL_PARTITION, WEB_FETCH_PARTITION, WEB_PDF_SETTINGS_KEY } from '../../shared/web-pdf'
import type { LibraryDatabase } from './database'
import type { DocumentService } from './document-service'
import { validateExternalHttpsUrl } from './literature-http'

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

export interface WebFetchWindowServiceOptions {
  database: LibraryDatabase
  documents: DocumentService
  tempLibraryDir: string
  getParentWindow: () => BrowserWindow | null
  allowInsecureTestBase?: string
}

/** 撞付费墙/人机校验时拉起无 window.paperflow、沙盒隔离的受控浏览器窗口并拦截 PDF 下载流。 */
export class WebFetchWindowService {
  private readonly database: LibraryDatabase
  private readonly documents: DocumentService
  private readonly tempLibraryDir: string
  private readonly getParentWindow: () => BrowserWindow | null
  private readonly allowInsecureTestBase?: string
  private readonly securedSessions = new WeakSet<Session>()
  private activeWindow: BrowserWindow | null = null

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
    if (!validated.persistWebSession) {
      await pruneWebFetchSession(session.fromPartition(WEB_FETCH_PARTITION), false).catch(() => {})
    }
    return this.getSettings()
  }

  async clearPersistedSession(): Promise<void> {
    await pruneWebFetchSession(session.fromPartition(WEB_FETCH_PARTITION), false)
    await pruneWebFetchSession(session.fromPartition(WEB_FETCH_EPHEMERAL_PARTITION), false).catch(() => {})
  }

  async openFetchWindow(input: OpenWebFetchWindowInput): Promise<OpenWebFetchWindowResult> {
    const validated = openWebFetchWindowInputSchema.parse(input)
    const targetUrl = validateExternalHttpsUrl(validated.url, this.allowInsecureTestBase).toString()

    if (this.activeWindow && !this.activeWindow.isDestroyed()) {
      this.activeWindow.focus()
      throw new Error('已有网页抓取窗口正在打开，请先完成或关闭当前抓取窗口。')
    }

    const { persistWebSession } = this.getSettings()
    const partition = persistWebSession ? WEB_FETCH_PARTITION : WEB_FETCH_EPHEMERAL_PARTITION
    const fetchSession = session.fromPartition(partition)
    if (!this.securedSessions.has(fetchSession)) {
      this.securedSessions.add(fetchSession)
      fetchSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      fetchSession.setPermissionCheckHandler(() => false)
    }

    mkdirSync(this.tempLibraryDir, { recursive: true })
    const parent = this.getParentWindow()
    const fetchWindow = new BrowserWindow({
      title: 'Foliopair · 在网页中验证并获取 PDF',
      width: 1080,
      height: 760,
      minWidth: 720,
      minHeight: 520,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      autoHideMenuBar: true,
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
    fetchWindow.setMenuBarVisibility(false)
    this.activeWindow = fetchWindow

    const wcId = fetchWindow.webContents.id
    let settled = false
    let importingDownload = false
    let cleanupPartPath: string | null = null

    const onHeadersReceived = (
      details: OnHeadersReceivedListenerDetails,
      callback: (response: { responseHeaders?: Record<string, string[]> }) => void
    ): void => {
      if (details.webContentsId === wcId && shouldForcePdfAttachment(details)) {
        callback({ responseHeaders: rewriteHeadersToAttachment(details.responseHeaders) })
        return
      }
      callback({})
    }
    fetchSession.webRequest.onHeadersReceived(onHeadersReceived)

    fetchWindow.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
      try {
        const safeUrl = validateExternalHttpsUrl(nextUrl, this.allowInsecureTestBase).toString()
        if (!fetchWindow.isDestroyed()) {
          void fetchWindow.loadURL(safeUrl)
        }
      } catch {
        // 拒绝非 HTTPS/内网协议弹窗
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
    fetchWindow.webContents.on('will-navigate', guardNavigation)
    fetchWindow.webContents.on('will-redirect', guardNavigation)
    fetchWindow.webContents.on('will-attach-webview', event => event.preventDefault())

    let onWillDownload: ((_event: Event, item: DownloadItem, webContents: WebContents) => void) | undefined

    try {
      return await new Promise<OpenWebFetchWindowResult>((resolve, reject) => {
        const finishResolve = (result: OpenWebFetchWindowResult): void => {
          if (settled) return
          settled = true
          if (!fetchWindow.isDestroyed()) fetchWindow.close()
          resolve(result)
        }
        const finishReject = (err: unknown): void => {
          if (settled) return
          settled = true
          if (!fetchWindow.isDestroyed()) fetchWindow.close()
          reject(err)
        }

        onWillDownload = (_event: Event, item: DownloadItem, webContents: WebContents): void => {
          if (webContents.id !== wcId || importingDownload || settled) {
            item.cancel()
            return
          }
          const totalBytes = item.getTotalBytes()
          if (totalBytes > MAX_PDF_BYTES) {
            item.cancel()
            finishReject(new Error('目标 PDF 超过 100 MiB 大小限制。'))
            return
          }

          importingDownload = true
          const partPath = join(this.tempLibraryDir, `.webfetch-${randomUUID()}.part`)
          cleanupPartPath = partPath
          item.setSavePath(partPath)

          item.on('updated', () => {
            if (item.getReceivedBytes() > MAX_PDF_BYTES || item.getTotalBytes() > MAX_PDF_BYTES) {
              item.cancel()
            }
          })

          item.once('done', (_doneEvent, state) => {
            if (state !== 'completed') {
              void unlink(partPath).catch(() => {})
              cleanupPartPath = null
              importingDownload = false
              if (!settled && state !== 'cancelled') {
                finishReject(new Error('网页 PDF 下载未完成，请重试。'))
              }
              return
            }

            const originalFilename = deriveSafePdfFilename(item.getFilename(), validated.title)
            void this.documents
              .importLocalFileStreaming({
                sourcePath: partPath,
                originalFilename,
                temporary: validated.temporary ?? true,
                sourceUrl: targetUrl,
                title: validated.title,
                tags: validated.tags,
                folderId: validated.folderId,
                deleteSource: true
              })
              .then(imported => {
                cleanupPartPath = null
                finishResolve({ status: imported.status, document: imported.document })
              })
              .catch(err => {
                cleanupPartPath = null
                importingDownload = false
                finishReject(err)
              })
          })
        }

        fetchSession.on('will-download', onWillDownload)
        fetchWindow.once('closed', () => {
          if (!settled) {
            settled = true
            resolve({ status: 'canceled' })
          }
        })

        void fetchWindow.loadURL(targetUrl).catch(err => {
          if (!settled) {
            // 忽略 ERR_ABORTED（部分站点在触发 PDF 下载/重定向时会中断导航请求）
            const msg = err instanceof Error ? err.message : String(err)
            if (!/ERR_ABORTED/i.test(msg)) {
              finishReject(new Error(`加载网页失败：${msg}`))
            }
          }
        })
      })
    } finally {
      if (this.activeWindow === fetchWindow) {
        this.activeWindow = null
      }
      fetchSession.webRequest.onHeadersReceived(null)
      if (onWillDownload) {
        fetchSession.removeListener('will-download', onWillDownload)
      }
      if (cleanupPartPath) {
        await unlink(cleanupPartPath).catch(() => {})
      }
      await pruneWebFetchSession(fetchSession, persistWebSession).catch(() => {})
    }
  }
}
