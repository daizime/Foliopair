export type RelatedPaperVerificationStatus = 'verified-oa' | 'verified-paywall' | 'unverified'

export interface AiRecommendedPaperCandidate {
  title: string
  authors: string[]
  year: number | null
  venue: string
  doi: string | null
  arxivId: string | null
  url: string | null
  reason: string
}

export interface RecommendedRelatedPaper {
  id: string
  title: string
  authors: string[]
  year: number | null
  venue: string
  doi: string | null
  arxivId: string | null
  reason: string
  verificationStatus: RelatedPaperVerificationStatus
  verificationNote: string
  pdfUrl: string | null
  landingUrl: string | null
  citationCount: number | null
  source: 'openalex' | 'arxiv' | 'ai-only'
}

export interface RelatedPaperRecommendationPayload {
  topicSummary: string
  papers: RecommendedRelatedPaper[]
}

export const RELATED_PAPERS_BLOCK_LANG = 'foliopair-papers'

const MAX_RECOMMENDED_PAPERS = 6

function containsControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/** 严格校验并清洗外部 HTTP(S) 链接，拒绝 javascript:/data:/file: 与内嵌凭据。 */
export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 1500 || containsControlChar(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

function parseYearValue(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1900 && raw <= 2100) {
    return raw
  }
  if (typeof raw === 'string') {
    const m = /\b(19\d{2}|20\d{2}|2100)\b/.exec(raw)
    if (m) return Number.parseInt(m[1], 10)
  }
  return null
}

function parseAuthorsList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map(item => cleanText(item, 80))
      .filter(Boolean)
      .slice(0, 6)
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,;，；]+/)
      .map(s => cleanText(s, 80))
      .filter(Boolean)
      .slice(0, 6)
  }
  return []
}

function cleanDoi(raw: unknown): string | null {
  const s = cleanText(raw, 200)
  if (!s) return null
  const cleaned = s
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)]+$/, '')
    .trim()
  return /^10\.\d{4,9}\/\S+$/i.test(cleaned) ? cleaned : null
}

function cleanArxivId(raw: unknown): string | null {
  const s = cleanText(raw, 120)
  if (!s) return null
  const urlMatch = /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)(?:\.pdf)?/i.exec(s)
  if (urlMatch) return urlMatch[1]
  const stripped = s.replace(/^arxiv:\s*/i, '').trim()
  return /^[0-9]{4}\.[0-9]{4,5}(?:v\d+)?$/i.test(stripped) ? stripped : null
}

function extractJsonText(rawOutput: string): string | null {
  const trimmed = rawOutput.trim()
  if (!trimmed) return null
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim()
  if (fenced) return fenced
  const firstObj = trimmed.indexOf('{')
  const lastObj = trimmed.lastIndexOf('}')
  if (firstObj !== -1 && lastObj > firstObj) {
    return trimmed.slice(firstObj, lastObj + 1)
  }
  const firstArr = trimmed.indexOf('[')
  const lastArr = trimmed.lastIndexOf(']')
  if (firstArr !== -1 && lastArr > firstArr) {
    return trimmed.slice(firstArr, lastArr + 1)
  }
  return null
}

/** 解析 AI 返回的相关论文推荐候选列表，去重并限制上限。 */
export function parseAiRelatedPaperCandidates(rawOutput: string): {
  topicSummary: string
  candidates: AiRecommendedPaperCandidate[]
} {
  const jsonText = extractJsonText(rawOutput)
  if (!jsonText) {
    return { topicSummary: '', candidates: [] }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return { topicSummary: '', candidates: [] }
  }

  const obj = !Array.isArray(parsed) && parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  const topicSummary = obj ? cleanText(obj.topicSummary ?? obj.summary ?? obj.topic, 300) : ''
  const rawList = Array.isArray(parsed)
    ? parsed
    : obj && Array.isArray(obj.papers)
      ? obj.papers
      : obj && Array.isArray(obj.items)
        ? obj.items
        : []

  const candidates: AiRecommendedPaperCandidate[] = []
  const seenTitles = new Set<string>()

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const title = cleanText(rec.title, 260)
    if (title.length < 2) continue
    const key = normalizeTitleKey(title)
    if (key && seenTitles.has(key)) continue
    if (key) seenTitles.add(key)

    candidates.push({
      title,
      authors: parseAuthorsList(rec.authors),
      year: parseYearValue(rec.year),
      venue: cleanText(rec.venue ?? rec.journal ?? rec.conference, 140),
      doi: cleanDoi(rec.doi),
      arxivId: cleanArxivId(rec.arxivId ?? rec.arxiv ?? rec.url),
      url: sanitizeHttpUrl(rec.url ?? rec.landingUrl ?? rec.pdfUrl),
      reason: cleanText(rec.reason ?? rec.rationale ?? rec.why, 360) || '与当前文献研究主题密切相关，建议对比其方法设计与实验结论。'
    })
    if (candidates.length >= MAX_RECOMMENDED_PAPERS) break
  }

  return { topicSummary, candidates }
}

/** 将带验证状态的推荐论文序列格式化为可持久化的 AI 对话 Markdown 消息（含 `foliopair-papers` 代码块）。 */
export function formatRelatedPapersMessage(payload: RelatedPaperRecommendationPayload): string {
  const papers = payload.papers.slice(0, MAX_RECOMMENDED_PAPERS)
  if (papers.length === 0) {
    return payload.topicSummary
      ? `${payload.topicSummary}\n\n暂未生成有效的结构化推荐论文，请在输入框补充具体方向或关键词后重试。`
      : '暂未生成有效的结构化推荐论文，请在输入框补充具体方向或关键词后重试。'
  }

  const verifiedOaCount = papers.filter(p => p.verificationStatus === 'verified-oa').length
  const verifiedPaywallCount = papers.filter(p => p.verificationStatus === 'verified-paywall').length
  const verifiedTotal = verifiedOaCount + verifiedPaywallCount

  const summaryParts: string[] = []
  if (payload.topicSummary.trim()) {
    summaryParts.push(payload.topicSummary.trim())
  }
  summaryParts.push(
    `已结合当前文献推荐 **${papers.length}** 篇相关论文，后台静默核验真实条目 **${verifiedTotal}** 篇` +
      (verifiedOaCount > 0 ? `（其中 **${verifiedOaCount}** 篇已定位开放获取 PDF 直链）` : '') +
      '。可直接在下方卡片选择「临时阅览」或「直接入库」。'
  )

  const sanitizedPayload: RelatedPaperRecommendationPayload = {
    topicSummary: payload.topicSummary.trim(),
    papers: papers.map(paper => ({
      ...paper,
      pdfUrl: sanitizeHttpUrl(paper.pdfUrl),
      landingUrl: sanitizeHttpUrl(paper.landingUrl)
    }))
  }

  return `${summaryParts.join('\n\n')}\n\n\`\`\`${RELATED_PAPERS_BLOCK_LANG}\n${JSON.stringify(sanitizedPayload, null, 2)}\n\`\`\``
}

function isValidVerificationStatus(value: unknown): value is RelatedPaperVerificationStatus {
  return value === 'verified-oa' || value === 'verified-paywall' || value === 'unverified'
}

function isValidSource(value: unknown): value is RecommendedRelatedPaper['source'] {
  return value === 'openalex' || value === 'arxiv' || value === 'ai-only'
}

/** 从已存储的 AI 对话消息文本中提取并安全校验 `foliopair-papers` 推荐论文列表。 */
export function parseRelatedPapersFromContent(content: string): {
  textBefore: string
  payload: RelatedPaperRecommendationPayload | null
  textAfter: string
} {
  if (!content) return { textBefore: '', payload: null, textAfter: '' }
  const blockRe = /```foliopair-papers[ \t]*\r?\n([\s\S]*?)```/i
  const match = blockRe.exec(content)
  if (!match) {
    return { textBefore: content, payload: null, textAfter: '' }
  }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(match[1])
  } catch {
    return { textBefore: content, payload: null, textAfter: '' }
  }

  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return { textBefore: content, payload: null, textAfter: '' }
  }
  const obj = rawJson as Record<string, unknown>
  const rawPapers = Array.isArray(obj.papers) ? obj.papers : []
  const papers: RecommendedRelatedPaper[] = []

  for (let idx = 0; idx < rawPapers.length && papers.length < MAX_RECOMMENDED_PAPERS; idx += 1) {
    const item = rawPapers[idx]
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const title = cleanText(rec.title, 260)
    if (!title) continue

    const verificationStatus: RelatedPaperVerificationStatus = isValidVerificationStatus(rec.verificationStatus)
      ? rec.verificationStatus
      : 'unverified'
    const pdfUrl = verificationStatus === 'verified-oa' ? sanitizeHttpUrl(rec.pdfUrl) : null
    const landingUrl = sanitizeHttpUrl(rec.landingUrl)

    papers.push({
      id: cleanText(rec.id, 160) || `rec-${idx + 1}`,
      title,
      authors: parseAuthorsList(rec.authors),
      year: parseYearValue(rec.year),
      venue: cleanText(rec.venue, 140),
      doi: cleanDoi(rec.doi),
      arxivId: cleanArxivId(rec.arxivId),
      reason: cleanText(rec.reason, 400) || '与当前文献研究方向高度相关。',
      verificationStatus: pdfUrl ? 'verified-oa' : verificationStatus === 'verified-oa' ? 'verified-paywall' : verificationStatus,
      verificationNote:
        cleanText(rec.verificationNote, 200) ||
        (pdfUrl
          ? '已在学术库核验真实条目与开放获取 PDF'
          : verificationStatus === 'verified-paywall'
            ? '已核验真实论文条目，点击将自动尝试直连或在受限时切换认证窗口'
            : '未在学术库核验到匹配条目，请核对后再打开'),
      pdfUrl,
      landingUrl,
      citationCount:
        typeof rec.citationCount === 'number' && Number.isFinite(rec.citationCount) && rec.citationCount >= 0
          ? Math.round(rec.citationCount)
          : null,
      source: isValidSource(rec.source) ? rec.source : 'ai-only'
    })
  }

  if (papers.length === 0) {
    return { textBefore: content, payload: null, textAfter: '' }
  }

  return {
    textBefore: content.slice(0, match.index).trim(),
    payload: {
      topicSummary: cleanText(obj.topicSummary, 300),
      papers
    },
    textAfter: content.slice(match.index + match[0].length).trim()
  }
}
