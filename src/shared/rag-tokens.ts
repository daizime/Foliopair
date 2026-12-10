const CJK_RUN_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/
const LATIN_TOKEN_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/gi
const EDGE_PUNCT_RE = /^[\s"'“”‘’`.,;:!?()[\]{}<>《》「」『』【】、。，；：！？…—–-]+|[\s"'“”‘’`.,;:!?()[\]{}<>《》「」『』【】、。，；：！？…—–-]+$/g
const INTERNAL_PUNCT_RE = /[\s"'“”‘’`.,;:!?()[\]{}<>《》「」『』【】、。，；：！？…—–\-_/\\|]+/g

const RAG_STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'are', 'was', 'were', 'been', 'have', 'has', 'had',
  'not', 'but', 'can', 'could', 'will', 'would', 'should', 'into', 'about', 'over', 'under', 'above',
  'below', 'between', 'what', 'which', 'when', 'where', 'how', 'why', 'who', 'whom', 'than', 'then',
  'there', 'their', 'they', 'them', 'these', 'those', 'such', 'only', 'also', 'more', 'most', 'very',
  'some', 'many', 'much', 'each', 'both', 'either', 'neither', 'all', 'any', 'does', 'did', 'doing',
  'please', 'explain', 'summarize', 'paper', 'article', 'study',
  '什么', '怎么', '如何', '为什么', '为何', '哪些', '哪个', '这个', '这段', '这里', '这篇', '论文', '文献',
  '文章', '作者', '他们', '我们', '你们', '请问', '请帮', '帮我', '详细', '解释', '一下', '关于', '以及',
  '或者', '但是', '不过', '因为', '所以', '如果', '那么', '可以', '能够', '进行', '通过', '使用', '采用',
  '基于', '研究', '分析', '主要', '核心', '结果', '结论', '方法', '实验', '问题', '句子', '翻译'
])

/** 归一化文本用于引文匹配与去标点比对。 */
export function normalizeMatchText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/-\s+/g, '-')
    .toLowerCase()
    .replace(INTERNAL_PUNCT_RE, ' ')
    .replace(EDGE_PUNCT_RE, '')
    .trim()
}

function tokenizeIntoList(text: string, includeCjkUnigrams: boolean): string[] {
  const normalized = text
    .normalize('NFKC')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .toLowerCase()
  const tokens: string[] = []

  LATIN_TOKEN_RE.lastIndex = 0
  let latinMatch: RegExpExecArray | null
  while ((latinMatch = LATIN_TOKEN_RE.exec(normalized)) !== null) {
    const raw = latinMatch[0]
    if (!raw) continue
    if (raw.includes('-')) {
      const parts = raw.split('-').filter(Boolean)
      const joined = parts.join('')
      if (joined.length >= 2) tokens.push(joined)
      for (const part of parts) {
        if (part.length >= 2 || /^\d+$/.test(part)) {
          tokens.push(part)
        }
      }
    } else if (raw.length >= 2 || /^\d+$/.test(raw)) {
      tokens.push(raw)
    }
  }

  CJK_RUN_RE.lastIndex = 0
  let cjkMatch: RegExpExecArray | null
  while ((cjkMatch = CJK_RUN_RE.exec(normalized)) !== null) {
    const run = cjkMatch[0]
    if (!run) continue
    if (run.length === 1) {
      if (includeCjkUnigrams) tokens.push(run)
      continue
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.push(run.slice(i, i + 2))
    }
    if (includeCjkUnigrams && run.length <= 4) {
      for (let i = 0; i < run.length; i += 1) {
        tokens.push(run[i])
      }
    }
  }

  return tokens
}

/** 提取中英文混合检索词元（英文/数字词 + 中文二元切片），用于 SQLite FTS5 与双语桥接检索。 */
export function tokenizeForRag(text: string): string[] {
  return tokenizeIntoList(text, true)
}

/** 为索引存储构建去重后的检索词元串。 */
export function buildRagSearchTokens(text: string, maxTokens = 800): string {
  const tokens = tokenizeForRag(text)
  const out: string[] = []
  const seen = new Set<string>()
  for (const tok of tokens) {
    if (seen.has(tok)) continue
    seen.add(tok)
    out.push(tok)
    if (out.length >= maxTokens) break
  }
  return out.join(' ')
}

/** 将自由输入安全转换为 SQLite FTS5 OR 查询串；无有效词元时返回 null。 */
export function buildSafeFtsQuery(rawQuery: string): string | null {
  if (!rawQuery || !rawQuery.trim()) return null
  const primaryTokens = tokenizeIntoList(rawQuery, false)
  const candidateList = primaryTokens.length > 0 ? primaryTokens : tokenizeIntoList(rawQuery, true)
  const terms: string[] = []
  const seen = new Set<string>()

  for (const token of candidateList) {
    const clean = token.replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/gi, '').toLowerCase()
    if (!clean || RAG_STOP_WORDS.has(clean) || seen.has(clean)) continue
    if (clean.length === 1 && !CJK_CHAR_RE.test(clean) && !/^\d$/.test(clean)) continue
    seen.add(clean)
    terms.push(`"${clean}"`)
    if (terms.length >= 18) break
  }

  if (terms.length === 0) return null
  return terms.join(' OR ')
}

function countCjkChars(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    if (CJK_CHAR_RE.test(text[i])) count += 1
  }
  return count
}

function hasEnoughQuoteSubstance(normalized: string): boolean {
  if (!normalized) return false
  const cjkCount = countCjkChars(normalized)
  if (cjkCount >= 4) return true
  const words = normalized.split(/\s+/).filter(Boolean)
  if (normalized.length >= 10 && words.length >= 2) return true
  if (normalized.length >= 12) return true
  return false
}

/** 评估双引号摘录文本与候选原文/译文段落的匹配度（0..1）。 */
export function scoreQuoteMatch(quoteText: string, candidateText: string): number {
  const qNorm = normalizeMatchText(quoteText)
  const cNorm = normalizeMatchText(candidateText)
  if (!hasEnoughQuoteSubstance(qNorm) || !cNorm) return 0

  if (cNorm === qNorm) return 1
  if (cNorm.includes(qNorm)) return 0.98

  const qCompact = qNorm.replace(/\s+/g, '')
  const cCompact = cNorm.replace(/\s+/g, '')
  if (qCompact.length >= 10 && cCompact.includes(qCompact)) return 0.95

  // 允许跨越句末标点或跨块截断的长片段按高比例前缀/后缀匹配
  if (qCompact.length >= 22) {
    const sliceLen = Math.max(14, Math.floor(qCompact.length * 0.65))
    const head = qCompact.slice(0, sliceLen)
    const tail = qCompact.slice(qCompact.length - sliceLen)
    if (cCompact.includes(head) || cCompact.includes(tail)) {
      return 0.78
    }
  }

  const qTokens = Array.from(new Set(tokenizeIntoList(quoteText, false)))
  const fallbackTokens = qTokens.length >= 2 ? qTokens : Array.from(new Set(tokenizeForRag(quoteText)))
  if (fallbackTokens.length < 2) return 0

  const cTokenSet = new Set(tokenizeForRag(candidateText))
  let hitCount = 0
  let nonStopTotal = 0
  let nonStopHits = 0
  for (const tok of fallbackTokens) {
    const isStop = RAG_STOP_WORDS.has(tok)
    if (!isStop) nonStopTotal += 1
    if (cTokenSet.has(tok)) {
      hitCount += 1
      if (!isStop) nonStopHits += 1
    }
  }

  if (hitCount < 2) return 0
  const rawRatio = hitCount / fallbackTokens.length
  const contentRatio = nonStopTotal > 0 ? nonStopHits / nonStopTotal : rawRatio
  const blended = rawRatio * 0.45 + contentRatio * 0.55
  return Math.min(0.89, blended * 0.9)
}

const SUMMARY_INTENT_RE =
  /总结|概括|综述|全文|整篇|全篇|通篇|核心贡献|核心问题|主要工作|整体框架|梳理脉络|重点内容|summarize|summary|overview|main contribution|key findings|whole paper|tl;?dr/i

/** 判断用户提问是否偏向整篇总结/概览，以便检索时补全首中尾结构化覆盖。 */
export function isSummaryOrOverviewIntent(question: string): boolean {
  return SUMMARY_INTENT_RE.test(question)
}
