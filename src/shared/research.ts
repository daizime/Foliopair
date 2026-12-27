/** 科研工作台只保存用户明确选入的摘录和笔记。页码始终指 PDF 页序。 */
export type Verdict = 'pending' | 'verified' | 'contradicted' | 'insufficient'
export const verdictLabels: Record<Verdict, string> = {
  pending: '待核验', verified: '已核验', contradicted: '与原文不符', insufficient: '证据不足'
}
export const sourceLabels = { manual: '手工摘录', annotation: '批注', ai: 'AI 回答' }
export interface Evidence {
  id: string
  page: number
  endPage: number
  dimension: string
  source: keyof typeof sourceLabels
  quote: string
  claim: string
  verdict: Verdict
  comment: string
}
export interface ResearchSource { documentId: string; cards: Evidence[] }
export interface ResearchBook {
  id: string
  revision: number
  title: string
  question: string
  notes: string
  draft: string
  dimensions: string[]
  sources: ResearchSource[]
}
export type BookSummary = Pick<ResearchBook, 'id' | 'title' | 'revision'>
export type ResearchFormat = 'md' | 'csv' | 'xlsx'
export type Titles = ReadonlyMap<string, string>

export const defaultDimensions = ['研究问题', '方法', '样本与数据', '实验条件', '结果', '局限', '创新点']

export function matrixRows(book: ResearchBook, titles: Titles): string[][] {
  return [
    ['对比维度', ...book.sources.map((source, i) => `[${i + 1}] ${titles.get(source.documentId) ?? '文献不可用'}`)],
    ...book.dimensions.map(dimension => [
      dimension, ...book.sources.map(source => source.cards.filter(card => card.dimension === dimension)
        .map(card => `${card.claim} · ${pageLabel(card)} · ${verdictLabels[card.verdict]}`).join('\n') || '未录入')
    ])
  ]
}

export function pageLabel(card: Pick<Evidence, 'page' | 'endPage'>): string {
  return 'P.' + card.page + (card.endPage > card.page ? '–' + card.endPage : '')
}

export function evidenceRows(book: ResearchBook, titles: Titles): string[][] {
  return [
    ['文献', '页码', '对比维度', '结论或待核验陈述', '摘录', '来源', '核验状态', '评注'],
    ...book.sources.flatMap((source, i) => source.cards.map(card => [
      `[${i + 1}] ${titles.get(source.documentId) ?? '文献不可用'}`, pageLabel(card), card.dimension,
      card.claim, card.quote, sourceLabels[card.source], verdictLabels[card.verdict], card.comment
    ]))
  ]
}

export function plainMarkdown(value: string) {
  return value.replace(/([\\`*_{}[\]()<>#+!|~&-])/g, '\\$1').replace(/[\r\n]+/g, ' ')
}

/** 按用户的核验结论汇总，既不推断缺失值，也不对不同实验条件下的数字排序。 */
export function buildReview(book: ResearchBook, titles: Titles): string {
  const lines = ['# ' + plainMarkdown(book.title), '', '## 研究问题', '', plainMarkdown(book.question) || '待补充']
  const gaps: string[] = []
  for (const dimension of book.dimensions) {
    const missing: string[] = []
    const claims = book.sources.flatMap((source, i) => {
      const verified = source.cards.filter(c => c.dimension === dimension && c.verdict === 'verified' && c.quote.trim())
      if (!verified.length) missing.push('[' + (i + 1) + ']')
      return verified.map(c => `- ${plainMarkdown(c.claim)} [${i + 1}, ${pageLabel(c)}] · ${plainMarkdown(titles.get(source.documentId) ?? '')}`)
    })
    lines.push('', '## ' + plainMarkdown(dimension), '', ...(claims.length ? claims : ['暂无已核验证据。']))
    if (missing.length) gaps.push('- ' + plainMarkdown(dimension) + ' · ' + missing.join('、') + ' 缺少已核验证据。')
  }
  if (gaps.length) lines.push('', '## 证据缺口', '', ...gaps)
  const other = book.sources.flatMap(source => source.cards).filter(card => card.verdict !== 'verified')
  lines.push('', '## 待解决的问题', '', `另有 ${other.length} 条未核验、存在分歧或证据不足的记录，未作为结论引用。`,
    '', '## 来源', '', ...book.sources.map((s, i) => `[${i + 1}] ${plainMarkdown(titles.get(s.documentId) ?? '')}`))
  return lines.join('\n')
}

export function compareExcerpt(quote: string, text: string) {
  // 保留数字之间的间隔，避免把不同数据列的 1 和 2 拼成 12。
  const clean = (value: string) => value.normalize('NFKC').replace(/\u00ad/gu, '')
    .replace(/(?<=[\p{Nd}.])\s+(?=\p{Nd})/gu, '\u0000').replace(/\s+/gu, '').toLowerCase()
  const needle = clean(quote)
  if (!needle) return 'empty'
  const haystack = clean(text)
  if (!haystack) return 'empty'
  const startsWithNumber = /^\p{Nd}/u.test(needle)
  const endsWithNumber = /\p{Nd}$/u.test(needle)
  let offset = 0
  while (offset < haystack.length) {
    const at = haystack.indexOf(needle, offset)
    if (at < 0) break
    const end = at + needle.length
    const prefix = haystack.slice(Math.max(0, at - 3), at)
    const suffix = haystack.slice(end, end + 3)
    const partialStart = startsWithNumber && /(?:[+−.\p{Nd}-]|\p{Nd},)$/u.test(prefix)
    const partialEnd = endsWithNumber && /^(?:[\p{Nd}%‰]|[.,]\p{Nd})/u.test(suffix)
    if (!partialStart && !partialEnd) return 'match'
    offset = at + 1
    if (startsWithNumber) while (offset < haystack.length && /\d/.test(haystack[offset])) offset++
  }
  return 'different'
}
