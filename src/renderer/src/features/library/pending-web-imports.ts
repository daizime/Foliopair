export type PendingWebImportStatus = 'downloading' | 'needs-auth' | 'verifying' | 'error'

export interface PendingWebImportItem {
  id: string
  url: string
  landingUrl?: string
  title: string
  meta?: string
  folderId?: string | null
  tags?: string[]
  status: PendingWebImportStatus
  reason?: string
  webTabId?: string
  createdAt: number
}

export const PENDING_WEB_IMPORTS_STORAGE_KEY = 'foliopair:pending-web-imports:v1'
const MAX_PERSISTED_PENDING_ITEMS = 30

export function normalizePaperMatchKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

export function derivePendingItemTitle(title: string | undefined, url: string): string {
  const clean = (title ?? '').trim()
  if (clean) return clean
  try {
    const parsed = new URL(url)
    const tail = parsed.pathname.split('/').filter(Boolean).pop()
    if (tail) return decodeURIComponent(tail).replace(/\.pdf$/i, '') || parsed.hostname
    return parsed.hostname.replace(/^www\./i, '') || url
  } catch {
    return url.slice(0, 80)
  }
}

export function findMatchingPendingWebImport(
  items: readonly PendingWebImportItem[],
  candidate: { url?: string | null; landingUrl?: string | null; title?: string | null }
): PendingWebImportItem | null {
  const urls = new Set([candidate.url, candidate.landingUrl].filter((u): u is string => Boolean(u && u.trim())))
  const titleKey = candidate.title ? normalizePaperMatchKey(candidate.title) : ''
  for (const item of items) {
    if (urls.has(item.url) || (item.landingUrl && urls.has(item.landingUrl))) {
      return item
    }
    if (titleKey && normalizePaperMatchKey(item.title) === titleKey) {
      return item
    }
  }
  return null
}

export function loadPersistedPendingWebImports(storage: Storage | null): PendingWebImportItem[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(PENDING_WEB_IMPORTS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: PendingWebImportItem[] = []
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      if (typeof row.id !== 'string' || typeof row.url !== 'string' || typeof row.title !== 'string') continue
      const url = row.url.trim()
      const title = row.title.trim()
      if (!url || !title) continue
      // 重启应用后，先前进行中的下载/验证统一恢复为可点击的待验证状态
      const status: PendingWebImportStatus = row.status === 'error' ? 'error' : 'needs-auth'
      out.push({
        id: row.id,
        url,
        ...(typeof row.landingUrl === 'string' && row.landingUrl.trim() ? { landingUrl: row.landingUrl.trim() } : {}),
        title,
        ...(typeof row.meta === 'string' && row.meta.trim() ? { meta: row.meta.trim() } : {}),
        ...(typeof row.folderId === 'string' || row.folderId === null ? { folderId: row.folderId } : {}),
        ...(Array.isArray(row.tags)
          ? { tags: row.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0) }
          : {}),
        status,
        ...(typeof row.reason === 'string' && row.reason.trim() ? { reason: row.reason.trim() } : {}),
        createdAt: typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) ? row.createdAt : Date.now()
      })
      if (out.length >= MAX_PERSISTED_PENDING_ITEMS) break
    }
    return out
  } catch {
    return []
  }
}

export function savePersistedPendingWebImports(
  storage: Storage | null,
  items: readonly PendingWebImportItem[]
): void {
  if (!storage) return
  try {
    const persistable = items
      .filter(item => item.status !== 'downloading')
      .slice(0, MAX_PERSISTED_PENDING_ITEMS)
      .map(item => ({
        id: item.id,
        url: item.url,
        ...(item.landingUrl ? { landingUrl: item.landingUrl } : {}),
        title: item.title,
        ...(item.meta ? { meta: item.meta } : {}),
        ...(item.folderId !== undefined ? { folderId: item.folderId } : {}),
        ...(item.tags && item.tags.length > 0 ? { tags: item.tags } : {}),
        status: item.status === 'error' ? 'error' : 'needs-auth',
        ...(item.reason ? { reason: item.reason } : {}),
        createdAt: item.createdAt
      }))
    if (persistable.length === 0) {
      storage.removeItem(PENDING_WEB_IMPORTS_STORAGE_KEY)
    } else {
      storage.setItem(PENDING_WEB_IMPORTS_STORAGE_KEY, JSON.stringify(persistable))
    }
  } catch {
    // 忽略浏览器本地存储配额限制
  }
}
