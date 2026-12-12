import type { SplitPane } from '../reader/split-panes'

export const OPEN_TABS_STORAGE_KEY = 'paperflow:open-tabs'
export const SPLIT_PANES_STORAGE_KEY = 'paperflow:split-panes'

function readArray(key: string): unknown[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

export function readTabIds(): string[] {
  return [...new Set(readArray(OPEN_TABS_STORAGE_KEY).filter((id): id is string => typeof id === 'string' && !!id))]
}

// 同一篇论文可以打开多栏，但每个栏位的 ID 必须唯一。
export function readSplitPanes(): SplitPane[] {
  const items = readArray(SPLIT_PANES_STORAGE_KEY)
  if (!items.length) {
    try {
      localStorage.removeItem('paperflow:secondary-document')
    } catch { /* 存储不可用时仍可在本次会话分屏。 */ }
  }
  const panes: SplitPane[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const { id, documentId, weight, viewMode } = item as Partial<SplitPane>
    if (typeof id !== 'string' || !id || seen.has(id) || typeof documentId !== 'string' || !documentId) continue
    seen.add(id)
    panes.push({
      id, documentId,
      weight: typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1,
      ...(viewMode === 'source' || viewMode === 'dual' || viewMode === 'translation' ? { viewMode } : {})
    })
  }
  return panes
}
