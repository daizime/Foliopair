import type { DocumentRecord, LibraryActivity, ReadingStatus } from '../../../../shared/contracts'

export interface CollectionRule {
  status?: ReadingStatus
  starred?: boolean
  notes?: boolean
  recent?: boolean
  tag?: string
  translation?: 'none' | 'partial' | 'some'
}

export interface Collection { name: string; rule: CollectionRule }

export const presets: Collection[] = [
  { name: '全部', rule: {} }, { name: '七天内新增', rule: { recent: true } },
  { name: '收藏', rule: { starred: true } }, { name: '待阅读', rule: { status: 'unread' } },
  { name: '在读', rule: { status: 'reading' } }, { name: '已读', rule: { status: 'done' } },
  { name: '含批注', rule: { notes: true } }, { name: '未翻译', rule: { translation: 'none' } },
  { name: '部分页有译文', rule: { translation: 'partial' } }
]

export function matchesCollection(doc: DocumentRecord, stats: LibraryActivity | undefined, rule: CollectionRule, now: number) {
  if (doc.isTemporary || (rule.starred && !doc.starred) || (rule.status && doc.readingStatus !== rule.status)) return false
  if (rule.recent && !(Date.parse(doc.importedAt) >= now - 7 * 86400000)) return false
  if (rule.tag && !doc.tags.some(tag => tag.toLowerCase() === rule.tag?.trim().toLowerCase())) return false
  if (rule.notes && !stats?.annotations) return false
  if (!rule.translation) return true
  if (!stats || stats.id !== doc.id) return false
  if (rule.translation === 'none') return stats.translatedPages === 0
  if (rule.translation === 'some') return stats.translatedPages > 0
  return stats.translatedPages > 0 && doc.pageCount !== null && stats.translatedPages < doc.pageCount
}

export const COLLECTION_KEY = 'foliopair:collections:v1'
export function parseCollections(raw: string | null): Collection[] {
  try {
    const items: unknown = JSON.parse(raw ?? '[]')
    if (!Array.isArray(items)) return []
    return items.filter((item): item is Collection => {
      const r = item?.rule
      return typeof item?.name === 'string' && item.name.trim() && item.name.length <= 40 &&
        !presets.some(p => p.name === item.name) && r && typeof r === 'object' && !Array.isArray(r) &&
        [undefined, 'unread', 'reading', 'done'].includes(r.status) &&
        [undefined, 'none', 'partial', 'some'].includes(r.translation) &&
        [r.notes, r.recent, r.starred].every(v => v === undefined || typeof v === 'boolean') &&
        (r.tag === undefined || typeof r.tag === 'string')
    }).slice(0, 50)
  } catch { return [] }
}
