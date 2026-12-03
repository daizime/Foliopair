import { DOC_DRAG_MIME, getActiveWorkspaceDrag, PANE_DRAG_MIME } from '../reader/split-panes'

/**
 * 从粘贴或拖拽的文本中识别单个学术论文网页链接、DOI 或 arXiv 编号。
 * 拒绝多行正文或普通文本，避免误触发全局粘贴直开。
 */
export function extractAcademicUrlFromText(raw: string): string | null {
  if (!raw) return null
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))
  if (lines.length !== 1) return null
  const candidate = lines[0]
  if (candidate.length === 0 || candidate.length > 1500) return null

  if (/^https?:\/\/\S+$/i.test(candidate)) {
    try {
      const parsed = new URL(candidate)
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
        return parsed.toString()
      }
    } catch {
      return null
    }
  }

  if (/^doi:\s*10\.\d{4,9}\/\S+$/i.test(candidate)) {
    return candidate.replace(/^doi:\s*/i, '').trim()
  }
  if (/^10\.\d{4,9}\/\S+$/i.test(candidate)) {
    return candidate
  }
  if (/^arxiv:\s*[0-9]{4}\.[0-9]{4,5}(?:v\d+)?$/i.test(candidate)) {
    return candidate.replace(/^arxiv:\s*/i, '').trim()
  }
  if (/^[0-9]{4}\.[0-9]{4,5}(?:v\d+)?$/i.test(candidate)) {
    return candidate
  }

  return null
}

function isInternalSplitOrFileDrag(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return true
  if (getActiveWorkspaceDrag()) return true
  const types = Array.from(dataTransfer.types ?? [])
  if (types.includes(DOC_DRAG_MIME) || types.includes(PANE_DRAG_MIME) || types.includes('Files') || dataTransfer.files.length > 0) {
    return true
  }
  return false
}

/**
 * 判断 dragenter/dragover 是否可能拖入了外部网页链接。
 * Chromium 出于安全策略在 dragenter 阶段禁止读取 getData()，仅在拖放带 uri-list 时提前高亮。
 */
export function hasDraggedWebUrl(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer || isInternalSplitOrFileDrag(dataTransfer)) return false
  const types = Array.from(dataTransfer.types ?? [])
  if (types.includes('text/uri-list')) return true
  if (types.includes('text/plain')) {
    const plain = dataTransfer.getData('text/plain')
    return extractAcademicUrlFromText(plain) !== null
  }
  return false
}

/** 在 drop 时提取被拖入的网页 URL / DOI / arXiv 链接。 */
export function extractDroppedWebUrl(dataTransfer: DataTransfer | null): string | null {
  if (!dataTransfer || isInternalSplitOrFileDrag(dataTransfer)) return null
  const uriList = dataTransfer.getData('text/uri-list')
  if (uriList) {
    const fromUri = extractAcademicUrlFromText(uriList)
    if (fromUri) return fromUri
  }
  const plain = dataTransfer.getData('text/plain')
  return plain ? extractAcademicUrlFromText(plain) : null
}
