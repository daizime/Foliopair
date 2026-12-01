import {
  pdfRectToViewport,
  viewportRectToPdf,
  type PageGeometry,
  type PageRect,
  type PageTextContent
} from './pdf-geometry'
import { composeAffine, displayScaleForViewport, viewportToDisplayRect } from './selection-bridges'
import type { PageGraphicHints } from './pdf-graphics'

export type LayoutBlockKind = 'heading' | 'paragraph' | 'caption' | 'formula' | 'list-item' | 'table' | 'figure'
export type FilteredReason = 'header' | 'footer' | 'page-number' | 'margin-stamp'

export interface AnalyzePageLayoutOptions {
  graphicHints?: PageGraphicHints
}

export interface FilteredLayoutItem {
  text: string
  reason: FilteredReason
  displayRect: PageRect
  pdfRect: PageRect
}

export interface SentenceFragment {
  pageNumber: number
  columnIndex: number
  rect: PageRect
  displayRect: PageRect
  textSlice: string
}

export interface AnalyzedSentence {
  id: string
  pageNumber: number
  order: number
  blockId: string
  blockKind: LayoutBlockKind
  columnIndex: number
  text: string
  rects: PageRect[]
  displayRects: PageRect[]
  bounds: PageRect
  displayBounds: PageRect
  fragments: SentenceFragment[]
  crossColumn: boolean
}

export interface InlineFormulaSpan {
  token: string
  fallbackText: string
  displayRect: PageRect
  baselineY: number
  lineFontSize: number
}

export interface AnalyzedBlock {
  id: string
  pageNumber: number
  order: number
  kind: LayoutBlockKind
  columnIndex: number
  fontSize: number
  isBold: boolean
  bounds: PageRect
  displayBounds: PageRect
  sentences: AnalyzedSentence[]
  inlineFormulas?: InlineFormulaSpan[]
  translationSourceText?: string
  continuedFromPrevColumn?: boolean
  continuesToNextColumn?: boolean
  continuedSentenceId?: string
}

export interface PageLayoutResult {
  pageNumber: number
  naturalWidth: number
  naturalHeight: number
  columnCount: number
  bodyFontSize: number
  hasText: boolean
  blocks: AnalyzedBlock[]
  sentences: AnalyzedSentence[]
  filteredItems: FilteredLayoutItem[]
}

/** 正交主阅读角度（度），用于将未归正旋转页转入逻辑左上阅读坐标后再恢复真实几何。 */
type ReadingOrientation = 0 | 90 | -90 | 180

interface ProjectedTextItem {
  str: string
  em: number
  isBold: boolean
  fontName: string
  fontFamily: string
  orientation: ReadingOrientation
  displayRect: PageRect
  pdfRect: PageRect
  logicalRect: PageRect
  baseline: number
  vx: number
  vy: number
  ux: number
  uy: number
  ax: number
  ay: number
  vw: number
  vh: number
  displayScale: number
}

interface LineSpan {
  item: ProjectedTextItem
  startInLine: number
  endInLine: number
}

interface LineSegment {
  text: string
  spans: LineSpan[]
  em: number
  isBold: boolean
  fontFamily: string
  displayRect: PageRect
  pdfRect: PageRect
  logicalRect: PageRect
  logicalBaseline: number
  columnIndex: number
  /** 当同行右侧附着孤立公式编号如 (1) 时记录，仅供分类和合并使用。 */
  trailingEquationTag?: LineSegment
  /** 跨栏预分类标记，避免整幅图表/表格被双栏阅读带劈裂。 */
  preClassifiedKind?: 'table' | 'figure'
}

interface LayoutBand {
  kind: 'spanning' | 'columns'
  columnCount: number
  linesByColumn: Map<number, LineSegment[]>
}

interface LineContribution {
  line: LineSegment
  blockStart: number
  blockEnd: number
  lineTextLength: number
}

interface DraftBlock {
  kind: LayoutBlockKind
  columnIndex: number
  lines: LineSegment[]
  fontSize: number
  isBold: boolean
}

interface RawSentenceSlice {
  text: string
  startOffset: number
  endOffset: number
}

const CAPTION_RE = /^(?:Fig\.|Figure|Table|Tab\.|Algorithm|Scheme|Chart|图|表)\s*[A-Za-z0-9]+(?:[.\-]\d+)?(?:\s*[:.\-–—]|$)/i
const EQUATION_TAG_RE = /^\(\s*\d+(?:\.\d+)*(?:[a-z])?\s*\)$/i
const PAGE_NUMBER_RE =
  /^(?:[-–—]\s*)?(?:\d{1,4}|[ivxlcdm]{1,6})(?:\s*[-–—])?$|^(?:page|p\.?)\s*\d+(?:\s*(?:of|\/)\s*\d+)?$|^第\s*\d+\s*页(?:\s*\/\s*共\s*\d+\s*页)?$/i
const NUMBERED_HEADING_RE = /^(?:\d+(?:\.\d+)*\.?|[IVXLCDM]+\.|Appendix\s+[A-Z]\b|第[一二三四五六七八九十\d]+[章节条款])\s+\S/i
const SUBSECTION_HEADING_RE = /^\d+\.\d+(?:\.\d+)*\.?\s+\S/
const STANDARD_HEADING_RE =
  /^(?:abstract|introduction|background|related work|methods?|methodology|materials and methods|experimental|experiments?|results?|discussion|conclusions?|acknowledg?ments?|references|appendix|摘要|引言|绪论|相关工作|方法|实验|结果|讨论|结论|致谢|参考文献)\s*$/i
const LIST_ITEM_RE = /^(?:[•●▪◦‣–—-]\s+|\[\d+\]\s*|\(\d+\)\s+|\([a-zA-Z]\)\s+|\d+\)\s+|(?:\d+\.)\s+(?=[A-Za-z\u4e00-\u9fff]))/
const MATH_OP_RE =
  /[=<>±∓×÷∑∏∫∂∇√∞≈≠≤≥∈∉∀∃⊕⊗⊖⊙⊘∘→←↔⇒⇔↦∅∩∪⊂⊃⊆⊇∧∨¬⊥⊤‖∝∼≃≅≡≢≪≫≺≻⪯⪰∣∤∥∠≜≔≕⟨⟩⌈⌉⌊⌋⋯⋮⋱′″\u2212·⋅∗ℝℕℤℚℂℙ𝔼\u0391-\u03A9\u03B1-\u03C9︷︸⏞⏟^_{}]/g
const MATH_OP_TEST_RE =
  /[=<>±∓×÷∑∏∫∂∇√∞≈≠≤≥∈∉∀∃⊕⊗⊖⊙⊘∘→←↔⇒⇔↦∅∩∪⊂⊃⊆⊇∧∨¬⊥⊤‖∝∼≃≅≡≢≪≫≺≻⪯⪰∣∤∥∠≜≔≕⟨⟩⌈⌉⌊⌋⋯⋮⋱′″\u2212·⋅∗ℝℕℤℚℂℙ𝔼\u0391-\u03A9\u03B1-\u03C9︷︸⏞⏟^_{}]/
const MATH_CLAUSE_WORDS = new Set([
  'if', 'else', 'otherwise', 'for', 'all', 'where', 'and', 'or',
  'subject', 'to', 'such', 'that', 'minimize', 'maximize', 'with', 'given', 'let', 'st'
])
const MATH_FUNC_AND_GREEK_WORDS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'exp', 'lim', 'limsup', 'liminf', 'min', 'max', 'argmin', 'argmax', 'sup', 'inf',
  'det', 'dim', 'ker', 'deg', 'mod', 'gcd', 'lcm', 'sgn', 'diag', 'span', 'var', 'cov', 'corr',
  'dom', 'iff', 'wrt', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta',
  'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi',
  'chi', 'psi', 'omega'
])
const CJK_CHAR_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/
const SENTENCE_TERMINAL_RE = /[.?!。？！:：]["')\]\u201d\u2019]*$/
const PRESERVED_HYPHEN_PREFIXES = new Set([
  'self', 'non', 'pre', 'post', 'multi', 'cross', 'co', 're', 'sub', 'anti', 'inter', 'intra',
  'semi', 'meta', 'end', 'state', 'fine', 'zero', 'few', 'real', 'high', 'low', 'large', 'open',
  'two', 'three', 'four', 'well', 'long', 'short', 'full', 'half', 'mini', 'micro', 'macro',
  'over', 'under', 'out', 'in', 'up', 'down', 'counter', 'hyper', 'super', 'ultra', 'pseudo',
  'of', 'the', 'to', 'and', 'or', 'by', 'on'
])

const ABBREVIATIONS = new Set([
  'e.g.', 'i.e.', 'etc.', 'et al.', 'vs.', 'cf.', 'fig.', 'figs.', 'eq.', 'eqs.',
  'tab.', 'tabs.', 'sec.', 'secs.', 'ref.', 'refs.', 'vol.', 'no.', 'pp.', 'dr.',
  'prof.', 'mr.', 'mrs.', 'ms.', 'inc.', 'ltd.', 'u.s.', 'u.k.', 'ca.', 'approx.',
  'al.', 'resp.', 'ch.', 'chap.', 'proc.', 'conf.', 'dept.', 'univ.'
])

function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function makeSentenceId(pageNumber: number, order: number, text: string, bounds: PageRect): string {
  const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
  const quantized = `${Math.round(bounds.x)},${Math.round(bounds.y)},${Math.round(bounds.width)},${Math.round(bounds.height)}`
  const hash = fnv1a32Hex(`${normalized}@${quantized}`)
  return `p${pageNumber}-s${String(order).padStart(3, '0')}-${hash}`
}

export function unionRects(rects: readonly PageRect[]): PageRect {
  if (rects.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)) continue
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y)
    maxX = Math.max(maxX, rect.x + rect.width)
    maxY = Math.max(maxY, rect.y + rect.height)
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 }
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY)
  }
}

function quantizeAngle(radians: number): ReadingOrientation {
  const deg = ((radians * 180) / Math.PI + 360) % 360
  if (deg >= 45 && deg < 135) return 90
  if (deg >= 135 && deg < 225) return 180
  if (deg >= 225 && deg < 315) return -90
  return 0
}

function rotatePointToLogical(x: number, y: number, w: number, h: number, orientation: ReadingOrientation): { x: number; y: number } {
  if (orientation === 90) return { x: y, y: w - x }
  if (orientation === -90) return { x: h - y, y: x }
  if (orientation === 180) return { x: w - x, y: h - y }
  return { x, y }
}

function rectToLogical(rect: PageRect, natW: number, natH: number, orientation: ReadingOrientation): PageRect {
  if (orientation === 0) return { ...rect }
  const corners = [
    rotatePointToLogical(rect.x, rect.y, natW, natH, orientation),
    rotatePointToLogical(rect.x + rect.width, rect.y, natW, natH, orientation),
    rotatePointToLogical(rect.x, rect.y + rect.height, natW, natH, orientation),
    rotatePointToLogical(rect.x + rect.width, rect.y + rect.height, natW, natH, orientation)
  ]
  const minX = Math.min(...corners.map(c => c.x))
  const minY = Math.min(...corners.map(c => c.y))
  const maxX = Math.max(...corners.map(c => c.x))
  const maxY = Math.max(...corners.map(c => c.y))
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

function buildItemRectsFromSubAdvance(
  item: ProjectedTextItem,
  geometry: PageGeometry,
  sStart: number,
  sEnd: number
): { viewportRect: PageRect; displayRect: PageRect; pdfRect: PageRect } {
  const ascent = 0.85
  const descent = -0.2
  const xs: number[] = []
  const ys: number[] = []
  for (const s of [sStart, sEnd]) {
    for (const t of [descent, ascent]) {
      xs.push(item.vx + s * item.ux + t * item.vh * item.ax)
      ys.push(item.vy + s * item.uy + t * item.vh * item.ay)
    }
  }
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const maxX = Math.max(...xs)
  const maxY = Math.max(...ys)
  const viewportRect: PageRect = {
    x: minX,
    y: minY,
    width: Math.max(0.5, maxX - minX),
    height: Math.max(0.5, maxY - minY)
  }
  const displayRect = viewportToDisplayRect(viewportRect, item.displayScale)
  const pdfRect = viewportRectToPdf(geometry, viewportRect)
  return { viewportRect, displayRect, pdfRect }
}

function projectTextItems(
  textContent: PageTextContent,
  geometry: PageGeometry
): {
  items: ProjectedTextItem[]
  dominantOrientation: ReadingOrientation
  natWidth: number
  natHeight: number
  logicalWidth: number
  logicalHeight: number
} {
  const displayScale = displayScaleForViewport(geometry.viewport)
  if (!Number.isFinite(displayScale) || displayScale <= 0) {
    return { items: [], dominantOrientation: 0, natWidth: 0, natHeight: 0, logicalWidth: 0, logicalHeight: 0 }
  }
  const natWidth = geometry.viewport.width / displayScale
  const natHeight = geometry.viewport.height / displayScale
  const styles = textContent.styles ?? {}
  const projected: ProjectedTextItem[] = []
  const orientationWeights: Record<ReadingOrientation, number> = { 0: 0, 90: 0, '-90': 0, 180: 0 }

  for (const raw of textContent.items) {
    if (!('str' in raw) || typeof raw.str !== 'string') continue
    if (raw.str.trim().length === 0) continue

    const m = composeAffine(geometry.viewport.transform, raw.transform)
    const [va, vb, vc, vd, vx, vy] = m
    const baseLen = Math.hypot(va, vb)
    const ascLen = Math.hypot(vc, vd)
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || baseLen <= 1e-6) continue

    const styleMeta = styles[raw.fontName]
    const verticalFont = Boolean(styleMeta?.vertical)
    const dirAngle = verticalFont ? Math.atan2(-vc, -vd) : Math.atan2(vb, va)
    const orientation = quantizeAngle(dirAngle)
    orientationWeights[orientation] += raw.str.trim().length

    const ux = va / baseLen
    const uy = vb / baseLen
    const vh = ascLen > 1e-6 ? ascLen : Math.max(baseLen, Math.abs((raw.height || 0) * displayScale))
    const ax = ascLen > 1e-6 ? vc / ascLen : -uy
    const ay = ascLen > 1e-6 ? vd / ascLen : ux

    const rawAdvance = (verticalFont ? raw.height : raw.width) * displayScale
    const vw = Number.isFinite(rawAdvance) && rawAdvance > 0
      ? rawAdvance
      : Math.max(baseLen * 0.52 * raw.str.length, vh * 0.4)
    const em = vh / displayScale
    if (!Number.isFinite(em) || em <= 0) continue

    const fontName = raw.fontName ?? ''
    const fontFamily = styleMeta?.fontFamily ?? ''
    const isBold = /bold|black|heavy|demi/i.test(`${fontName} ${fontFamily}`)

    const stubItem: ProjectedTextItem = {
      str: raw.str,
      em,
      isBold,
      fontName,
      fontFamily,
      orientation,
      displayRect: { x: 0, y: 0, width: 0, height: 0 },
      pdfRect: { x: 0, y: 0, width: 0, height: 0 },
      logicalRect: { x: 0, y: 0, width: 0, height: 0 },
      baseline: 0,
      vx,
      vy,
      ux,
      uy,
      ax,
      ay,
      vw,
      vh,
      displayScale
    }
    const { displayRect, pdfRect } = buildItemRectsFromSubAdvance(stubItem, geometry, 0, vw)
    stubItem.displayRect = displayRect
    stubItem.pdfRect = pdfRect
    projected.push(stubItem)
  }

  let dominantOrientation: ReadingOrientation = 0
  let bestWeight = -1
  for (const angle of [0, 90, -90, 180] as const) {
    if (orientationWeights[angle] > bestWeight) {
      bestWeight = orientationWeights[angle]
      dominantOrientation = angle
    }
  }

  const sideways = dominantOrientation === 90 || dominantOrientation === -90
  const logicalWidth = sideways ? natHeight : natWidth
  const logicalHeight = sideways ? natWidth : natHeight

  for (const item of projected) {
    item.logicalRect = rectToLogical(item.displayRect, natWidth, natHeight, dominantOrientation)
    const logicalOrigin = rotatePointToLogical(
      item.vx / displayScale,
      item.vy / displayScale,
      natWidth,
      natHeight,
      dominantOrientation
    )
    item.baseline = Number.isFinite(logicalOrigin.y) ? logicalOrigin.y : item.logicalRect.y + item.logicalRect.height * 0.82
  }

  return { items: projected, dominantOrientation, natWidth, natHeight, logicalWidth, logicalHeight }
}

function isMarginStamp(item: ProjectedTextItem, dominantOrientation: ReadingOrientation, logicalWidth: number): boolean {
  const orthogonal = Math.abs(((item.orientation - dominantOrientation + 540) % 360) - 180)
  // 若文本与页面主导阅读方向正交（近似 90°/270°），且窄窄贴在页面最左/最右 8% 边距内，判定为边栏印记
  const nearHorizontalEdge =
    item.logicalRect.x + item.logicalRect.width <= logicalWidth * 0.085 ||
    item.logicalRect.x >= logicalWidth * 0.915
  return Math.abs(orthogonal - 90) <= 5 && nearHorizontalEdge
}

function weightedMedian(values: Array<{ value: number; weight: number }>): number {
  if (values.length === 0) return 11
  const sorted = [...values].sort((a, b) => a.value - b.value)
  const totalWeight = sorted.reduce((sum, entry) => sum + entry.weight, 0)
  let acc = 0
  for (const entry of sorted) {
    acc += entry.weight
    if (acc >= totalWeight * 0.5) return entry.value
  }
  return sorted[sorted.length - 1].value
}

function shouldInsertSpaceBetween(leftText: string, rightText: string, gap: number, minEm: number): boolean {
  if (!leftText || !rightText) return false
  if (/\s$/.test(leftText) || /^\s/.test(rightText)) return false
  const leftLast = leftText[leftText.length - 1]
  const rightFirst = rightText[0]
  if (CJK_CHAR_RE.test(leftLast) && CJK_CHAR_RE.test(rightFirst)) {
    return gap > minEm * 0.45
  }
  return gap > Math.max(0.14 * minEm, 0.8)
}

function buildLineSegment(items: ProjectedTextItem[]): LineSegment {
  const sorted = [...items].sort((a, b) => a.logicalRect.x - b.logicalRect.x)
  let text = ''
  const spans: LineSpan[] = []
  let prevRight = sorted[0].logicalRect.x
  let prevEm = sorted[0].em

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i]
    const cleanStr = item.str.replace(/^\s+|\s+$/g, '')
    if (!cleanStr) continue
    if (i > 0) {
      const gap = item.logicalRect.x - prevRight
      if (shouldInsertSpaceBetween(text, cleanStr, gap, Math.min(prevEm, item.em))) {
        text += ' '
      }
    }
    const startInLine = text.length
    text += cleanStr
    spans.push({ item, startInLine, endInLine: text.length })
    prevRight = Math.max(prevRight, item.logicalRect.x + item.logicalRect.width)
    prevEm = item.em
  }

  const weightEntries = sorted.map(it => ({ value: it.em, weight: Math.max(1, it.str.trim().length) }))
  const em = weightedMedian(weightEntries)
  const boldWeight = sorted.reduce((acc, it) => acc + (it.isBold ? it.str.trim().length : 0), 0)
  const totalWeight = sorted.reduce((acc, it) => acc + it.str.trim().length, 0)
  const baselineEntries = sorted.map(it => ({ value: it.baseline, weight: Math.max(1, it.str.trim().length) }))

  return {
    text,
    spans,
    em,
    isBold: totalWeight > 0 && boldWeight / totalWeight >= 0.6,
    fontFamily: sorted[0]?.fontFamily ?? '',
    displayRect: unionRects(sorted.map(it => it.displayRect)),
    pdfRect: unionRects(sorted.map(it => it.pdfRect)),
    logicalRect: unionRects(sorted.map(it => it.logicalRect)),
    logicalBaseline: weightedMedian(baselineEntries),
    columnIndex: 0
  }
}

function clusterIntoLineSegments(items: ProjectedTextItem[]): LineSegment[] {
  if (items.length === 0) return []
  // 先聚类正常字号行主体，再将上下标等小字号项优先吸附至水平邻近的宿主行，避免被他栏误抢
  const approxBodyEm = weightedMedian(
    items.map(it => ({ value: it.em, weight: Math.max(1, it.str.trim().length) }))
  )
  const ordered = [...items].sort((a, b) => a.baseline - b.baseline || a.logicalRect.x - b.logicalRect.x)
  const primaryItems = ordered.filter(it => it.em >= approxBodyEm * 0.85)
  const scriptItems = ordered.filter(it => it.em < approxBodyEm * 0.85)

  const rowClusters: Array<{
    baseline: number
    anchorEm: number
    maxEm: number
    minY: number
    maxY: number
    items: ProjectedTextItem[]
  }> = []

  const collidesHorizontallyAcrossRows = (
    rowAnchorEm: number,
    rowItems: readonly ProjectedTextItem[],
    candidate: ProjectedTextItem
  ): boolean => {
    if (candidate.em < rowAnchorEm * 0.85) return false
    return rowItems.some(existing => {
      if (existing.em < rowAnchorEm * 0.85) return false
      const minEm = Math.min(existing.em, candidate.em)
      const maxEm = Math.max(existing.em, candidate.em)
      if (minEm < maxEm * 0.82) return false
      const horizOverlap =
        Math.min(existing.logicalRect.x + existing.logicalRect.width, candidate.logicalRect.x + candidate.logicalRect.width) -
        Math.max(existing.logicalRect.x, candidate.logicalRect.x)
      return horizOverlap > 1.5 && Math.abs(candidate.baseline - existing.baseline) >= minEm * 0.45
    })
  }

  const rowMinHorizGap = (rowItems: readonly ProjectedTextItem[], candidate: ProjectedTextItem): number => {
    let minGap = Number.POSITIVE_INFINITY
    for (const existing of rowItems) {
      const gap = Math.max(
        0,
        existing.logicalRect.x - (candidate.logicalRect.x + candidate.logicalRect.width),
        candidate.logicalRect.x - (existing.logicalRect.x + existing.logicalRect.width)
      )
      if (gap < minGap) minGap = gap
    }
    return minGap
  }

  const appendToRow = (row: (typeof rowClusters)[number], item: ProjectedTextItem): void => {
    row.items.push(item)
    if (item.em > row.anchorEm * 1.15 && item.em <= row.anchorEm * 1.8) {
      row.anchorEm = item.em
      row.baseline = item.baseline
    } else if (item.em >= row.maxEm * 0.82) {
      const prevCount = row.items.length - 1
      row.baseline = (row.baseline * prevCount + item.baseline) / row.items.length
    }
    row.maxEm = Math.max(row.maxEm, item.em)
    row.minY = Math.min(row.minY, item.logicalRect.y)
    row.maxY = Math.max(row.maxY, item.logicalRect.y + item.logicalRect.height)
  }

  for (const item of primaryItems) {
    let matched: (typeof rowClusters)[number] | null = null
    let bestScore = Number.POSITIVE_INFINITY
    for (let i = rowClusters.length - 1; i >= Math.max(0, rowClusters.length - 12); i -= 1) {
      const row = rowClusters[i]
      const rawMaxEm = Math.max(row.anchorEm, item.em)
      const effectiveEm =
        rawMaxEm >= 13.5 ? Math.min(rawMaxEm, Math.min(row.anchorEm, item.em) * 1.35) : rawMaxEm
      const tol = Math.max(0.45 * effectiveEm, 2.5)
      const dist = Math.abs(item.baseline - row.baseline)
      if (dist <= tol && !collidesHorizontallyAcrossRows(row.anchorEm, row.items, item)) {
        const horizPenalty = rowMinHorizGap(row.items, item) > Math.max(2.5 * effectiveEm, 24) ? 2.5 : 0
        const score = dist + horizPenalty
        if (score < bestScore) {
          bestScore = score
          matched = row
        }
        continue
      }
      const vOverlap = Math.min(row.maxY, item.logicalRect.y + item.logicalRect.height) - Math.max(row.minY, item.logicalRect.y)
      if (
        vOverlap >= Math.min(row.maxEm, item.em) * 0.25 &&
        dist <= Math.max(row.anchorEm, item.em) * 0.85 &&
        !collidesHorizontallyAcrossRows(row.anchorEm, row.items, item)
      ) {
        const horizGap = rowMinHorizGap(row.items, item)
        if (horizGap <= Math.max(1.1 * Math.max(row.anchorEm, item.em), 8)) {
          const score = dist + 0.5
          if (score < bestScore) {
            bestScore = score
            matched = row
          }
        }
      }
    }
    if (matched) {
      appendToRow(matched, item)
    } else {
      rowClusters.push({
        baseline: item.baseline,
        anchorEm: item.em,
        maxEm: item.em,
        minY: item.logicalRect.y,
        maxY: item.logicalRect.y + item.logicalRect.height,
        items: [item]
      })
    }
  }

  for (const item of scriptItems) {
    let matched: (typeof rowClusters)[number] | null = null
    let bestScore = Number.POSITIVE_INFINITY

    for (const row of rowClusters) {
      const rawMaxEm = Math.max(row.anchorEm, item.em)
      const horizGap = rowMinHorizGap(row.items, item)
      const maxAdjGap = Math.max(1.25 * rawMaxEm, 10)
      const dist = Math.abs(item.baseline - row.baseline)
      if (horizGap <= maxAdjGap && dist <= rawMaxEm * 0.72 && !collidesHorizontallyAcrossRows(row.anchorEm, row.items, item)) {
        const score = dist + horizGap * 0.15
        if (score < bestScore) {
          bestScore = score
          matched = row
        }
      }
    }

    if (!matched) {
      for (const row of rowClusters) {
        const rawMaxEm = Math.max(row.anchorEm, item.em)
        const effectiveEm =
          rawMaxEm >= 13.5 ? Math.min(rawMaxEm, Math.min(row.anchorEm, item.em) * 1.35) : rawMaxEm
        const tol = Math.max(0.45 * effectiveEm, 2.5)
        const dist = Math.abs(item.baseline - row.baseline)
        if (dist <= tol && !collidesHorizontallyAcrossRows(row.anchorEm, row.items, item)) {
          const horizPenalty = rowMinHorizGap(row.items, item) > Math.max(2.5 * effectiveEm, 24) ? 2.5 : 0
          const score = dist + horizPenalty
          if (score < bestScore) {
            bestScore = score
            matched = row
          }
        }
      }
    }

    if (matched) {
      appendToRow(matched, item)
    } else {
      rowClusters.push({
        baseline: item.baseline,
        anchorEm: item.em,
        maxEm: item.em,
        minY: item.logicalRect.y,
        maxY: item.logicalRect.y + item.logicalRect.height,
        items: [item]
      })
    }
  }

  // 桥接同栏中与相邻行文字垂直交叠且水平紧邻的孤立浮沉算符簇（如 marginalization 与 to push 之间略偏上的 ⊕）
  for (let pass = 0; pass < 2; pass += 1) {
    let mergedAny = false
    for (let i = 0; i < rowClusters.length; i += 1) {
      const src = rowClusters[i]
      if (src.items.length === 0 || src.items.length > 3) continue
      const srcText = src.items.map(it => it.str.trim()).join('')
      if (!srcText || srcText.length > 4 || /[A-Za-z0-9]{2,}/.test(srcText) || !MATH_OP_TEST_RE.test(srcText)) {
        continue
      }
      const srcMinX = Math.min(...src.items.map(it => it.logicalRect.x))
      const srcMaxX = Math.max(...src.items.map(it => it.logicalRect.x + it.logicalRect.width))
      let bestTargetIdx = -1
      let bestDist = Number.POSITIVE_INFINITY
      for (let j = 0; j < rowClusters.length; j += 1) {
        if (i === j) continue
        const dst = rowClusters[j]
        if (dst.items.length === 0) continue
        const vOverlap = Math.min(src.maxY, dst.maxY) - Math.max(src.minY, dst.minY)
        if (vOverlap < Math.min(src.maxEm, dst.maxEm) * 0.2) continue
        const dist = Math.abs(src.baseline - dst.baseline)
        if (dist > Math.max(src.anchorEm, dst.anchorEm) * 0.85) continue
        const dstHasNearby = dst.items.some(existing => {
          const gap = Math.max(
            existing.logicalRect.x - srcMaxX,
            srcMinX - (existing.logicalRect.x + existing.logicalRect.width)
          )
          return gap <= Math.max(dst.anchorEm * 1.2, 12)
        })
        const dstCollides = src.items.some(srcIt => collidesHorizontallyAcrossRows(dst.anchorEm, dst.items, srcIt))
        if (dstHasNearby && !dstCollides && dist < bestDist) {
          bestDist = dist
          bestTargetIdx = j
        }
      }
      if (bestTargetIdx !== -1) {
        const target = rowClusters[bestTargetIdx]
        for (const it of src.items) target.items.push(it)
        target.maxEm = Math.max(target.maxEm, src.maxEm)
        target.minY = Math.min(target.minY, src.minY)
        target.maxY = Math.max(target.maxY, src.maxY)
        rowClusters.splice(i, 1)
        mergedAny = true
        break
      }
    }
    if (!mergedAny) break
  }

  // 每行内部按水平较大栏隙拆分为独立 LineSegment（用局部组字号阈值，避免同行另一栏的大号公式算符抬高阈值吞并栏隙）
  const segments: LineSegment[] = []
  for (const row of rowClusters) {
    const lineItems = [...row.items].sort((a, b) => a.logicalRect.x - b.logicalRect.x)
    let currentGroup: ProjectedTextItem[] = [lineItems[0]]
    let groupRight = lineItems[0].logicalRect.x + lineItems[0].logicalRect.width
    let groupEm = lineItems[0].em
    const rowSegments: LineSegment[] = []

    for (let i = 1; i < lineItems.length; i += 1) {
      const next = lineItems[i]
      const gap = next.logicalRect.x - groupRight
      const localSplitThreshold = Math.max(1.35 * Math.min(groupEm, next.em), 11.5)
      if (gap > localSplitThreshold) {
        const built = buildLineSegment(currentGroup)
        if (built.text.length > 0) rowSegments.push(built)
        currentGroup = [next]
        groupRight = next.logicalRect.x + next.logicalRect.width
        groupEm = next.em
      } else {
        currentGroup.push(next)
        groupRight = Math.max(groupRight, next.logicalRect.x + next.logicalRect.width)
        groupEm = Math.max(groupEm, next.em)
      }
    }
    const lastBuilt = buildLineSegment(currentGroup)
    if (lastBuilt.text.length > 0) rowSegments.push(lastBuilt)

    // 同行右侧紧随孤立公式编号 (1) / (2.1) 且左侧片段像公式时，先附挂以便整组判定为 formula（兼容双栏并行行）
    for (let k = 0; k < rowSegments.length; k += 1) {
      const seg = rowSegments[k]
      const nextSeg = rowSegments[k + 1]
      if (
        nextSeg &&
        EQUATION_TAG_RE.test(nextSeg.text.trim()) &&
        seg.text.length <= 120 &&
        !CAPTION_RE.test(seg.text) &&
        !NUMBERED_HEADING_RE.test(seg.text) &&
        (MATH_OP_TEST_RE.test(seg.text) || rowSegments.length === 2)
      ) {
        seg.trailingEquationTag = nextSeg
        segments.push(seg)
        k += 1
        continue
      }
      segments.push(seg)
    }
  }

  return segments.sort((a, b) => a.logicalBaseline - b.logicalBaseline || a.logicalRect.x - b.logicalRect.x)
}

function splitEquationTagIfNotFormula(
  lines: LineSegment[],
  bodyFontSize = 0,
  bodyFontName = '',
  fractionBars: readonly PageRect[] = []
): LineSegment[] {
  const expanded: LineSegment[] = []
  for (const line of lines) {
    if (line.trailingEquationTag && !looksLikeFormulaLine(line, bodyFontSize, true, bodyFontName, fractionBars)) {
      const tag = line.trailingEquationTag
      line.trailingEquationTag = undefined
      expanded.push(line, tag)
    } else {
      expanded.push(line)
    }
  }
  return expanded.sort((a, b) => a.logicalBaseline - b.logicalBaseline || a.logicalRect.x - b.logicalRect.x)
}

function filterSinglePageEdgeItems(
  lines: LineSegment[],
  logicalHeight: number,
  bodyFontSize: number
): { bodyLines: LineSegment[]; filtered: FilteredLayoutItem[] } {
  if (lines.length === 0 || logicalHeight <= 0) {
    return { bodyLines: lines, filtered: [] }
  }
  const topBand = logicalHeight * 0.115
  const bottomBand = logicalHeight * 0.885
  const strictTop = logicalHeight * 0.085
  const strictBottom = logicalHeight * 0.915

  const innerLines = lines.filter(line => {
    const cy = line.logicalRect.y + line.logicalRect.height / 2
    return cy >= strictTop && cy <= strictBottom
  })
  const innerMinY = innerLines.length > 0 ? Math.min(...innerLines.map(l => l.logicalRect.y)) : strictTop
  const innerMaxY =
    innerLines.length > 0 ? Math.max(...innerLines.map(l => l.logicalRect.y + l.logicalRect.height)) : strictBottom

  const bodyLines: LineSegment[] = []
  const filtered: FilteredLayoutItem[] = []

  for (const line of lines) {
    const trimmed = line.text.trim()
    const cy = line.logicalRect.y + line.logicalRect.height / 2
    const inTopMargin = cy < topBand
    const inBottomMargin = cy > bottomBand
    const protectedHeading = line.em >= bodyFontSize * 1.15 || CAPTION_RE.test(trimmed) || NUMBERED_HEADING_RE.test(trimmed)

    if ((inTopMargin || inBottomMargin) && PAGE_NUMBER_RE.test(trimmed) && line.em <= bodyFontSize * 1.08) {
      filtered.push({ text: trimmed, reason: 'page-number', displayRect: line.displayRect, pdfRect: line.pdfRect })
      continue
    }

    if (!protectedHeading && cy < strictTop) {
      const gapBelow = innerMinY - (line.logicalRect.y + line.logicalRect.height)
      if (gapBelow >= bodyFontSize * 1.35 && line.em <= bodyFontSize * 1.02 && trimmed.length <= 100) {
        filtered.push({ text: trimmed, reason: 'header', displayRect: line.displayRect, pdfRect: line.pdfRect })
        continue
      }
    }

    if (!protectedHeading && cy > strictBottom) {
      const gapAbove = line.logicalRect.y - innerMaxY
      if (gapAbove >= bodyFontSize * 1.35 && line.em <= bodyFontSize * 1.02 && trimmed.length <= 100) {
        filtered.push({ text: trimmed, reason: 'footer', displayRect: line.displayRect, pdfRect: line.pdfRect })
        continue
      }
    }

    bodyLines.push(line)
  }

  return { bodyLines, filtered }
}

interface GutterCandidate {
  splitX: number
  gutterLeft: number
  gutterRight: number
  gutterWidth: number
  leftCount: number
  rightCount: number
}

function quantileSorted(sortedAsc: readonly number[], q: number): number {
  if (sortedAsc.length === 0) return 0
  const pos = (sortedAsc.length - 1) * Math.max(0, Math.min(1, q))
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedAsc[lo]
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo)
}

function medianNumber(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 基于视觉行与文本 Span 投影统一探测多栏栏隙，同时兼容「初轮已分开」与「窄栏隙粘连」两类行段：
 * 1. 先剔除跨栏图表内部散落短标签、图表题注与跨栏大标题对栏隙扫描的干扰；
 * 2. 对混合布局（跨栏图/摘要 + 下方双栏）按无跨线区域分组投票；
 * 3. 对嵌入式 2 列表格/单栏长文启用双侧正文词密与宽度护栏，避免误拆单栏页。
 */
function findBestColumnGutterByRows(
  lines: readonly LineSegment[],
  bodyFontSize: number,
  logicalHints: PageGraphicHints | null = null
): GutterCandidate | null {
  if (lines.length < 4) return null

  const graphicObstacles = logicalHints
    ? [...logicalHints.imageRects, ...logicalHints.vectorDiagramRects, ...logicalHints.tableRuleRegions]
    : []

  const nonTitleNoCaption = lines.filter(line => {
    const trimmed = line.text.trim()
    if (!trimmed || CAPTION_RE.test(trimmed)) return false
    if (line.em >= bodyFontSize * 1.35 && countProseWords(trimmed).total >= 2) return false
    return true
  })

  const filteredByGraphics =
    graphicObstacles.length > 0
      ? nonTitleNoCaption.filter(line => {
          const prose = countProseWords(line.text.trim())
          if (prose.total >= 10) return true
          return !graphicObstacles.some(reg => isRectInsideRegion(line.logicalRect, reg, 3))
        })
      : nonTitleNoCaption

  const voteLines =
    filteredByGraphics.length >= 4
      ? filteredByGraphics
      : nonTitleNoCaption.length >= 4
        ? nonTitleNoCaption
        : lines
  if (voteLines.length < 4) return null

  const minX = Math.min(...voteLines.map(l => l.logicalRect.x))
  const maxX = Math.max(...voteLines.map(l => l.logicalRect.x + l.logicalRect.width))
  const span = maxX - minX
  if (span < Math.max(120, bodyFontSize * 10)) return null

  const minGutterWidth = Math.max(bodyFontSize * 0.76, 7.5)
  const searchStart = minX + span * 0.2
  const searchEnd = maxX - span * 0.2
  const rows = buildVisualRows(voteLines)
  if (rows.length < 2) return null

  const rawMids: number[] = []
  for (const row of rows) {
    const rowSpans = row.segments.flatMap(seg => seg.spans).sort((a, b) => a.item.logicalRect.x - b.item.logicalRect.x)
    for (let i = 0; i < rowSpans.length - 1; i += 1) {
      const a = rowSpans[i].item.logicalRect.x + rowSpans[i].item.logicalRect.width
      const b = rowSpans[i + 1].item.logicalRect.x
      if (b - a < minGutterWidth) continue
      const mid = (a + b) / 2
      if (mid >= searchStart && mid <= searchEnd) {
        rawMids.push(mid)
      }
    }
  }
  for (let x = searchStart; x <= searchEnd; x += 4) {
    rawMids.push(x)
  }

  rawMids.sort((a, b) => a - b)
  const uniqueMids: number[] = []
  for (const m of rawMids) {
    if (uniqueMids.length === 0 || m - uniqueMids[uniqueMids.length - 1] >= 2) {
      uniqueMids.push(m)
    }
  }

  interface EvaluatedRow {
    kind: 'left' | 'right' | 'both' | 'crossing'
    strongCrossing: boolean
    top: number
    bottom: number
    leftMinX: number
    leftMaxRight: number
    rightMinX: number
    rightMaxRight: number
    leftWords: number
    rightWords: number
    gap: number
  }

  let bestCandidate: GutterCandidate | null = null
  let bestScore = -1

  for (const mid of uniqueMids) {
    const evaluated: EvaluatedRow[] = []

    for (const row of rows) {
      const spans = row.segments.flatMap(seg => seg.spans)
      if (spans.length === 0) continue

      const hasCrossingItem = spans.some(s => {
        const ir = s.item.logicalRect
        return ir.x < mid - 3 && ir.x + ir.width > mid + 3
      })

      const leftSpans: LineSpan[] = []
      const rightSpans: LineSpan[] = []
      for (const s of spans) {
        const cx = s.item.logicalRect.x + s.item.logicalRect.width / 2
        if (cx < mid) leftSpans.push(s)
        else rightSpans.push(s)
      }

      const strongCrossing =
        row.rect.x < mid - Math.max(bodyFontSize, 8) && row.rect.x + row.rect.width > mid + Math.max(bodyFontSize, 8)

      if (hasCrossingItem) {
        evaluated.push({
          kind: 'crossing',
          strongCrossing: true,
          top: row.rect.y,
          bottom: row.rect.y + row.rect.height,
          leftMinX: row.rect.x,
          leftMaxRight: row.rect.x + row.rect.width,
          rightMinX: row.rect.x,
          rightMaxRight: row.rect.x + row.rect.width,
          leftWords: 0,
          rightWords: 0,
          gap: 0
        })
        continue
      }

      const leftMinX = leftSpans.length > 0 ? Math.min(...leftSpans.map(s => s.item.logicalRect.x)) : 0
      const leftMaxRight =
        leftSpans.length > 0 ? Math.max(...leftSpans.map(s => s.item.logicalRect.x + s.item.logicalRect.width)) : 0
      const rightMinX = rightSpans.length > 0 ? Math.min(...rightSpans.map(s => s.item.logicalRect.x)) : 0
      const rightMaxRight =
        rightSpans.length > 0 ? Math.max(...rightSpans.map(s => s.item.logicalRect.x + s.item.logicalRect.width)) : 0

      if (leftSpans.length > 0 && rightSpans.length === 0) {
        evaluated.push({
          kind: 'left',
          strongCrossing: false,
          top: row.rect.y,
          bottom: row.rect.y + row.rect.height,
          leftMinX,
          leftMaxRight,
          rightMinX: 0,
          rightMaxRight: 0,
          leftWords: countProseWords(leftSpans.map(s => s.item.str).join(' ')).total,
          rightWords: 0,
          gap: 0
        })
      } else if (rightSpans.length > 0 && leftSpans.length === 0) {
        evaluated.push({
          kind: 'right',
          strongCrossing: false,
          top: row.rect.y,
          bottom: row.rect.y + row.rect.height,
          leftMinX: 0,
          leftMaxRight: 0,
          rightMinX,
          rightMaxRight,
          leftWords: 0,
          rightWords: countProseWords(rightSpans.map(s => s.item.str).join(' ')).total,
          gap: 0
        })
      } else if (leftSpans.length > 0 && rightSpans.length > 0) {
        const gap = rightMinX - leftMaxRight
        const splitClean = gap >= minGutterWidth && leftMaxRight <= mid + 2.5 && rightMinX >= mid - 2.5
        if (splitClean) {
          evaluated.push({
            kind: 'both',
            strongCrossing: false,
            top: row.rect.y,
            bottom: row.rect.y + row.rect.height,
            leftMinX,
            leftMaxRight,
            rightMinX,
            rightMaxRight,
            leftWords: countProseWords(leftSpans.map(s => s.item.str).join(' ')).total,
            rightWords: countProseWords(rightSpans.map(s => s.item.str).join(' ')).total,
            gap
          })
        } else {
          evaluated.push({
            kind: 'crossing',
            strongCrossing,
            top: row.rect.y,
            bottom: row.rect.y + row.rect.height,
            leftMinX,
            leftMaxRight,
            rightMinX,
            rightMaxRight,
            leftWords: 0,
            rightWords: 0,
            gap: 0
          })
        }
      }
    }

    if (evaluated.length < 2) continue

    const leftRowsAll = evaluated.filter(e => e.kind === 'left' || e.kind === 'both')
    const rightRowsAll = evaluated.filter(e => e.kind === 'right' || e.kind === 'both')
    const bothRowsAll = evaluated.filter(e => e.kind === 'both')
    const crossingAll = evaluated.filter(e => e.kind === 'crossing')
    if (leftRowsAll.length < 2 || rightRowsAll.length < 2) continue
    if (
      evaluated.length < 4 &&
      (crossingAll.length > 0 ||
        bothRowsAll.length < 2 ||
        !bothRowsAll.every(
          e => e.leftWords >= 4 && e.rightWords >= 4 && e.gap >= Math.max(minGutterWidth, bodyFontSize * 1.1)
        ))
    ) {
      continue
    }

    // 将页面按强跨栏正文带拆分为连续垂直区域（支持「通栏图/标题/摘要 + 双栏正文」混排页）
    const nonCrossBands: EvaluatedRow[][] = []
    let curBand: EvaluatedRow[] = []
    for (const e of evaluated) {
      if (e.kind === 'crossing' && e.strongCrossing) {
        if (curBand.length > 0) {
          nonCrossBands.push(curBand)
          curBand = []
        }
      } else if (e.kind !== 'crossing') {
        curBand.push(e)
      }
    }
    if (curBand.length > 0) nonCrossBands.push(curBand)

    const validBandRows: EvaluatedRow[] = []
    for (const band of nonCrossBands) {
      const bLeft = band.filter(e => e.kind === 'left' || e.kind === 'both')
      const bRight = band.filter(e => e.kind === 'right' || e.kind === 'both')
      const bBoth = band.filter(e => e.kind === 'both')
      if (bLeft.length < 2 || bRight.length < 2) continue

      const bOverlapY =
        Math.min(Math.max(...bLeft.map(e => e.bottom)), Math.max(...bRight.map(e => e.bottom))) -
        Math.max(Math.min(...bLeft.map(e => e.top)), Math.min(...bRight.map(e => e.top)))
      if (bOverlapY <= bodyFontSize * 0.8) continue

      const bLeftSpan = Math.max(...bLeft.map(e => e.leftMaxRight)) - Math.min(...bLeft.map(e => e.leftMinX))
      const bRightSpan = Math.max(...bRight.map(e => e.rightMaxRight)) - Math.min(...bRight.map(e => e.rightMinX))
      if (bLeftSpan < span * 0.16 || bRightSpan < span * 0.16) continue

      // 防止单栏长文内嵌一个 2 列表格被误识别为双栏（双栏带应有足够多行正文词密度）
      const leftProseRows = bLeft.filter(e => e.leftWords >= 4).length
      const rightProseRows = bRight.filter(e => e.rightWords >= 4).length
      const medianLWords = medianNumber(bLeft.map(e => e.leftWords))
      const medianRWords = medianNumber(bRight.map(e => e.rightWords))
      const tabularOnly =
        bBoth.length > 0 &&
        (leftProseRows === 0 || rightProseRows === 0 || medianLWords < 3 || medianRWords < 3) &&
        crossingAll.length > evaluated.length * 0.2

      if (tabularOnly) continue
      if (bBoth.length >= 2 || (bLeft.length >= 2 && bRight.length >= 2)) {
        validBandRows.push(...band)
      }
    }

    const globalOverlapY =
      Math.min(Math.max(...leftRowsAll.map(e => e.bottom)), Math.max(...rightRowsAll.map(e => e.bottom))) -
      Math.max(Math.min(...leftRowsAll.map(e => e.top)), Math.min(...rightRowsAll.map(e => e.top)))
    const minShare = Math.max(2, evaluated.length * 0.16)
    const passesGlobal =
      crossingAll.length <= Math.floor(evaluated.length * 0.15) &&
      leftRowsAll.length >= minShare &&
      rightRowsAll.length >= minShare &&
      globalOverlapY > bodyFontSize * 0.8

    const validLeft = validBandRows.filter(e => e.kind === 'left' || e.kind === 'both')
    const validRight = validBandRows.filter(e => e.kind === 'right' || e.kind === 'both')
    const validBoth = validBandRows.filter(e => e.kind === 'both')
    const validProseLeft = validLeft.filter(e => e.leftWords >= 4).length
    const validProseRight = validRight.filter(e => e.rightWords >= 4).length
    const passesMixedBands =
      (validBoth.length >= 3 || Math.min(validLeft.length, validRight.length) >= 4) &&
      validProseLeft >= 2 &&
      validProseRight >= 2

    if (!passesGlobal && !passesMixedBands) continue

    const activeLeft = validLeft.length >= 2 ? validLeft : leftRowsAll
    const activeRight = validRight.length >= 2 ? validRight : rightRowsAll
    const activeBoth = validBoth.length > 0 ? validBoth : evaluated.filter(e => e.kind === 'both')

    const activeLeftSpan = Math.max(...activeLeft.map(e => e.leftMaxRight)) - Math.min(...activeLeft.map(e => e.leftMinX))
    const activeRightSpan = Math.max(...activeRight.map(e => e.rightMaxRight)) - Math.min(...activeRight.map(e => e.rightMinX))
    if (activeLeftSpan < span * 0.18 || activeRightSpan < span * 0.18) continue

    const sortedLeftRights = activeLeft.map(e => e.leftMaxRight).sort((a, b) => a - b)
    const sortedRightLefts = activeRight.map(e => e.rightMinX).sort((a, b) => a - b)
    let gutterLeft = quantileSorted(sortedLeftRights, 0.85)
    let gutterRight = quantileSorted(sortedRightLefts, 0.15)

    if (gutterRight - gutterLeft < minGutterWidth * 0.8) {
      if (activeBoth.length > 0) {
        const gapsSorted = [...activeBoth].sort((a, b) => a.gap - b.gap)
        const ref = gapsSorted[Math.floor(gapsSorted.length * 0.25)]
        gutterLeft = ref.leftMaxRight
        gutterRight = ref.rightMinX
      } else {
        gutterLeft = Math.max(...activeLeft.map(e => e.leftMaxRight))
        gutterRight = Math.min(...activeRight.map(e => e.rightMinX))
      }
    }
    const gutterWidth = gutterRight - gutterLeft
    if (gutterWidth < minGutterWidth * 0.75) continue

    const splitX = (gutterLeft + gutterRight) / 2
    const effectiveWidth = Math.min(gutterWidth, Math.max(24, bodyFontSize * 3.2))
    const pairWeight = Math.min(activeLeft.length, activeRight.length) + activeBoth.length * 1.5
    const proseBalanceBonus = Math.min(validProseLeft, validProseRight) * 0.75
    const score =
      (pairWeight + proseBalanceBonus) * effectiveWidth -
      crossingAll.filter(e => e.strongCrossing).length * effectiveWidth * 0.35

    if (score > bestScore) {
      bestScore = score
      bestCandidate = {
        splitX,
        gutterLeft,
        gutterRight,
        gutterWidth,
        leftCount: activeLeft.length,
        rightCount: activeRight.length
      }
    }
  }

  return bestCandidate
}

function isValidSecondaryColumnSplit(subsetLines: readonly LineSegment[], candidate: GutterCandidate): boolean {
  const rows = buildVisualRows(subsetLines)
  if (rows.length < 4) return false
  const minX = Math.min(...subsetLines.map(l => l.logicalRect.x))
  const maxX = Math.max(...subsetLines.map(l => l.logicalRect.x + l.logicalRect.width))
  const subsetSpan = Math.max(1, maxX - minX)

  let nonCaptionCount = 0
  let crossingCount = 0
  let crossingProseCount = 0
  let hasCrossingCaption = false

  for (const row of rows) {
    const text = row.text.trim()
    const crosses = row.segments.some(
      seg => seg.logicalRect.x < candidate.splitX - 2 && seg.logicalRect.x + seg.logicalRect.width > candidate.splitX + 2
    )
    if (CAPTION_RE.test(text)) {
      if (crosses) hasCrossingCaption = true
      continue
    }
    nonCaptionCount += 1
    if (crosses) {
      crossingCount += 1
      if (countProseWords(text).total >= 4 && row.rect.width >= subsetSpan * 0.55) {
        crossingProseCount += 1
      }
    }
  }

  if (nonCaptionCount < 4) return false
  if (crossingProseCount >= 2) return false
  if (hasCrossingCaption && crossingProseCount >= 1) return false
  return crossingCount <= Math.floor(nonCaptionCount * 0.2)
}

function detectColumnGutters(
  lines: readonly LineSegment[],
  bodyFontSize: number,
  logicalHints: PageGraphicHints | null = null
): GutterCandidate[] {
  const firstSplit = findBestColumnGutterByRows(lines, bodyFontSize, logicalHints)
  if (!firstSplit) return []

  const gutters = [firstSplit]
  const leftSubset = lines.filter(l => l.logicalRect.x + l.logicalRect.width <= firstSplit.splitX + 2)
  const rightSubset = lines.filter(l => l.logicalRect.x >= firstSplit.splitX - 2)

  // 最多支持 3 栏检测（在左右任意一侧若宽度仍够且出现清晰副栏隙，可继续细分，同时拒绝栏内表格伪栏隙）
  const leftSecond = findBestColumnGutterByRows(leftSubset, bodyFontSize, logicalHints)
  if (
    leftSecond &&
    Math.abs(leftSecond.splitX - firstSplit.splitX) >= Math.max(80, bodyFontSize * 6) &&
    isValidSecondaryColumnSplit(leftSubset, leftSecond)
  ) {
    gutters.push(leftSecond)
  } else {
    const rightSecond = findBestColumnGutterByRows(rightSubset, bodyFontSize, logicalHints)
    if (
      rightSecond &&
      Math.abs(rightSecond.splitX - firstSplit.splitX) >= Math.max(80, bodyFontSize * 6) &&
      isValidSecondaryColumnSplit(rightSubset, rightSecond)
    ) {
      gutters.push(rightSecond)
    }
  }

  return gutters.sort((a, b) => a.splitX - b.splitX)
}

/**
 * 若整页检测出全局栏隙，将误跨栏粘连在同一视觉行上的多栏文本按真实栏隙拆回各自栏内的独立 LineSegment；
 * 真正横跨栏隙的大标题/通栏正文（其跨越栏隙处的词间距仅常规词距且可能单串跨越）保留不拆。
 */
function splitLinesAtColumnGutters(lines: LineSegment[], gutters: readonly GutterCandidate[]): LineSegment[] {
  if (gutters.length === 0 || lines.length === 0) return lines
  const sortedGutters = [...gutters].sort((a, b) => a.splitX - b.splitX)
  const result: LineSegment[] = []

  const splitRecursive = (line: LineSegment, gutterIdx: number): void => {
    if (gutterIdx >= sortedGutters.length) {
      result.push(line)
      return
    }
    const g = sortedGutters[gutterIdx]
    const crossesGutter = line.logicalRect.x < g.splitX && line.logicalRect.x + line.logicalRect.width > g.splitX
    if (!crossesGutter || line.spans.length < 2) {
      splitRecursive(line, gutterIdx + 1)
      return
    }

    const hasCrossingItem = line.spans.some(s => {
      const r = s.item.logicalRect
      return r.x < g.splitX - 3 && r.x + r.width > g.splitX + 3
    })
    if (hasCrossingItem) {
      splitRecursive(line, gutterIdx + 1)
      return
    }

    const leftItems: ProjectedTextItem[] = []
    const rightItems: ProjectedTextItem[] = []
    for (const s of line.spans) {
      const cx = s.item.logicalRect.x + s.item.logicalRect.width / 2
      if (cx < g.splitX) leftItems.push(s.item)
      else rightItems.push(s.item)
    }
    if (leftItems.length === 0 || rightItems.length === 0) {
      splitRecursive(line, gutterIdx + 1)
      return
    }

    const leftMaxRight = Math.max(...leftItems.map(it => it.logicalRect.x + it.logicalRect.width))
    const rightMinX = Math.min(...rightItems.map(it => it.logicalRect.x))
    const actualGap = rightMinX - leftMaxRight
    const minGap = Math.max(0.72 * line.em, Math.min(g.gutterWidth * 0.5, 9), 6.2)

    if (actualGap < minGap) {
      splitRecursive(line, gutterIdx + 1)
      return
    }

    const leftSeg = buildLineSegment(leftItems)
    const rightSeg = buildLineSegment(rightItems)
    if (line.trailingEquationTag) rightSeg.trailingEquationTag = line.trailingEquationTag
    if (leftSeg.text.length > 0) result.push(leftSeg)
    if (rightSeg.text.length > 0) splitRecursive(rightSeg, gutterIdx + 1)
  }

  for (const line of lines) {
    splitRecursive(line, 0)
  }

  return result.sort((a, b) => a.logicalBaseline - b.logicalBaseline || a.logicalRect.x - b.logicalRect.x)
}

function isSpanningLine(line: LineSegment, splits: readonly number[], bodyFontSize: number): boolean {
  const margin = Math.max(bodyFontSize * 1.4, 12)
  for (const splitX of splits) {
    if (line.logicalRect.x < splitX - margin && line.logicalRect.x + line.logicalRect.width > splitX + margin) {
      return true
    }
  }
  return false
}

function assignColumnIndex(line: LineSegment, splits: readonly number[]): number {
  const cx = line.logicalRect.x + line.logicalRect.width / 2
  for (let i = 0; i < splits.length; i += 1) {
    if (cx < splits[i]) return i + 1
  }
  return splits.length + 1
}

function toLogicalGraphicHints(
  hints: PageGraphicHints | undefined,
  natW: number,
  natH: number,
  orientation: ReadingOrientation
): PageGraphicHints | null {
  if (!hints) return null
  if (orientation === 0) return hints
  const mapRects = (rects: readonly PageRect[]): PageRect[] =>
    rects.map(r => rectToLogical(r, natW, natH, orientation))
  return {
    imageRects: mapRects(hints.imageRects),
    vectorDiagramRects: mapRects(hints.vectorDiagramRects),
    horizontalRules: mapRects(hints.horizontalRules),
    verticalRules: mapRects(hints.verticalRules),
    tableRuleRegions: mapRects(hints.tableRuleRegions),
    fractionBars: mapRects(hints.fractionBars)
  }
}

interface VisualRow {
  segments: LineSegment[]
  rect: PageRect
  baseline: number
  em: number
  isBold: boolean
  text: string
  hasTrailingEquationTag: boolean
  preKind?: 'table' | 'figure' | 'formula' | 'caption' | null
}

function buildVisualRows(lines: readonly LineSegment[]): VisualRow[] {
  if (lines.length === 0) return []
  const ordered = [...lines].sort((a, b) => a.logicalBaseline - b.logicalBaseline || a.logicalRect.x - b.logicalRect.x)
  const rows: Array<{ baseline: number; minEm: number; segments: LineSegment[] }> = []

  for (const line of ordered) {
    const prev = rows[rows.length - 1]
    if (prev && Math.abs(line.logicalBaseline - prev.baseline) <= Math.max(Math.min(prev.minEm, line.em) * 0.48, 3)) {
      prev.segments.push(line)
      prev.baseline = (prev.baseline * (prev.segments.length - 1) + line.logicalBaseline) / prev.segments.length
      prev.minEm = Math.min(prev.minEm, line.em)
    } else {
      rows.push({ baseline: line.logicalBaseline, minEm: line.em, segments: [line] })
    }
  }

  return rows.map(group => {
    const segments = [...group.segments].sort((a, b) => a.logicalRect.x - b.logicalRect.x)
    const rect = unionRects(segments.map(s => s.logicalRect))
    const em = weightedMedian(segments.map(s => ({ value: s.em, weight: Math.max(1, s.text.length) })))
    const boldChars = segments.reduce((sum, s) => sum + (s.isBold ? s.text.length : 0), 0)
    const totalChars = segments.reduce((sum, s) => sum + s.text.length, 0)
    return {
      segments,
      rect,
      baseline: group.baseline,
      em,
      isBold: totalChars > 0 && boldChars * 2 >= totalChars,
      text: segments.map(s => s.text.trim()).filter(Boolean).join(' '),
      hasTrailingEquationTag: segments.some(s => Boolean(s.trailingEquationTag))
    }
  })
}

function rectOverlapArea(a: PageRect, b: PageRect): number {
  const ow = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const oh = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return ow > 0 && oh > 0 ? ow * oh : 0
}

function isRectInsideRegion(inner: PageRect, region: PageRect, tol = 4): boolean {
  const cx = inner.x + inner.width / 2
  const cy = inner.y + inner.height / 2
  if (
    cx >= region.x - tol &&
    cx <= region.x + region.width + tol &&
    cy >= region.y - tol &&
    cy <= region.y + region.height + tol
  ) {
    return true
  }
  const innerArea = Math.max(1, inner.width * inner.height)
  const padded: PageRect = {
    x: region.x - tol,
    y: region.y - tol,
    width: region.width + tol * 2,
    height: region.height + tol * 2
  }
  return rectOverlapArea(inner, padded) / innerArea >= 0.5
}

function isCompactTableCellText(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  if (/^(?:[-–—]+|[\d,.]+%?|\$\s*[\d,.]+|\[[^\]]{1,16}\])$/.test(t)) return true
  return countProseWords(t).total <= 4 && t.length <= 36
}

function isTabularMultiCellRow(row: VisualRow): boolean {
  if (row.hasTrailingEquationTag || row.segments.length < 2) return false
  const firstText = row.segments[0].text.trim()
  if (CAPTION_RE.test(firstText)) return false

  if (row.segments.length === 2 && LIST_ITEM_RE.test(firstText) && countProseWords(row.segments[1].text).total >= 4) {
    return false
  }

  if (row.segments.length >= 3) {
    const wordCounts = row.segments.map(s => countProseWords(s.text).total).sort((a, b) => a - b)
    const medianWords = wordCounts[Math.floor(wordCounts.length / 2)]
    return medianWords <= 5
  }

  // row.segments.length === 2
  const gap = row.segments[1].logicalRect.x - (row.segments[0].logicalRect.x + row.segments[0].logicalRect.width)
  if (gap < Math.max(row.em * 1.6, 14)) return false
  const hasCompactMetric = row.segments.some(s =>
    /^(?:[-–—]+|\d+(?:\.\d+)?%?|\[\$\/[^\]]+\]|\[[^\]]{1,16}\])$/.test(s.text.trim())
  )
  if (hasCompactMetric) return true
  return row.segments.every(s => isCompactTableCellText(s.text))
}

function markSpanningTablesAndFigures(
  lines: LineSegment[],
  splits: readonly number[],
  logicalHints: PageGraphicHints | null,
  bodyFontSize: number
): void {
  if (splits.length === 0 || lines.length === 0) return
  const rows = buildVisualRows(lines)
  const firstSplit = splits[0]
  const lastSplit = splits[splits.length - 1]
  const crossesAnySplit = (r: PageRect): boolean =>
    splits.some(sx => r.x < sx - Math.max(bodyFontSize, 8) && r.x + r.width > sx + Math.max(bodyFontSize, 8))

  // 1. 跨栏 tableRuleRegions 与无框多格跨栏行（>= 3 格且跨越 split）预标记为 spanning table
  const spanningTableRegions = (logicalHints?.tableRuleRegions ?? []).filter(reg => crossesAnySplit(reg))
  const isSingleColumnProseSegment = (seg: LineSegment): boolean => {
    if (isSpanningLine(seg, splits, bodyFontSize)) return false
    const words = countProseWords(seg.text)
    if (words.total >= 6 || words.long >= 4) return true
    if (seg.logicalRect.width >= bodyFontSize * 12 && words.total >= 4) return true
    return SENTENCE_TERMINAL_RE.test(seg.text.trim()) && words.total >= 4 && words.long >= 2
  }
  const rowTabularSpanning = rows.map(row => {
    if (row.segments.some(s => CAPTION_RE.test(s.text.trim()))) return false
    const inRuleBox = spanningTableRegions.some(reg => isRectInsideRegion(row.rect, reg, 4))
    if (inRuleBox) {
      if (row.segments.length <= 2 && row.segments.every(s => countProseWords(s.text).total >= 9)) {
        return false
      }
      return !(row.segments.length === 1 && countProseWords(row.segments[0].text).total >= 10)
    }
    const spansCols = row.rect.x < firstSplit - 8 && row.rect.x + row.rect.width > lastSplit + 8
    if (!spansCols || row.segments.length < 3 || row.hasTrailingEquationTag) return false
    // 单栏正文与另一栏图表刻度等短标签同高时，不能把整行连同正文误标为跨栏表
    if (row.segments.some(isSingleColumnProseSegment)) return false
    const wordCounts = row.segments.map(s => countProseWords(s.text).total).sort((a, b) => a - b)
    return wordCounts[Math.floor(wordCounts.length / 2)] <= 4
  })

  for (let i = 0; i < rows.length; i += 1) {
    if (!rowTabularSpanning[i]) continue
    let j = i
    while (
      j + 1 < rows.length &&
      rowTabularSpanning[j + 1] &&
      rows[j + 1].baseline - rows[j].baseline <= bodyFontSize * 3.5
    ) {
      j += 1
    }
    const inRuleRegion = spanningTableRegions.some(reg => isRectInsideRegion(rows[i].rect, reg, 4))
    if (j - i + 1 >= 2 || inRuleRegion) {
      for (let k = i; k <= j; k += 1) {
        const rowInRule = spanningTableRegions.some(reg => isRectInsideRegion(rows[k].rect, reg, 4))
        for (const seg of rows[k].segments) {
          if (rowInRule && !spanningTableRegions.some(reg => isRectInsideRegion(seg.logicalRect, reg, 4))) {
            continue
          }
          seg.preClassifiedKind = 'table'
        }
      }
    }
    i = j
  }

  // 2. 跨栏矢量图/栅格图内部标签预标记为 spanning figure
  if (logicalHints) {
    const spanningImages = logicalHints.imageRects.filter(r => crossesAnySplit(r))
    const spanningDiagrams = logicalHints.vectorDiagramRects.filter(
      r => crossesAnySplit(r) && !spanningTableRegions.some(tr => rectOverlapArea(r, tr) >= r.width * r.height * 0.7)
    )
    for (const row of rows) {
      if (row.segments.some(s => s.preClassifiedKind || CAPTION_RE.test(s.text.trim()))) continue
      const inImage = spanningImages.some(img => isRectInsideRegion(row.rect, img, 3))
      const inDiagram = spanningDiagrams.some(diag => isRectInsideRegion(row.rect, diag, 3))
      if (inImage || inDiagram) {
        if (row.segments.length === 1 && countProseWords(row.segments[0].text).total >= 10 && SENTENCE_TERMINAL_RE.test(row.text)) {
          continue
        }
        for (const seg of row.segments) {
          const segInSpanningGraphic =
            spanningImages.some(img => isRectInsideRegion(seg.logicalRect, img, 3)) ||
            spanningDiagrams.some(diag => isRectInsideRegion(seg.logicalRect, diag, 3))
          if (segInSpanningGraphic) {
            seg.preClassifiedKind = 'figure'
          }
        }
      }
    }
  }
}

function buildReadingBands(lines: LineSegment[], splits: readonly number[], bodyFontSize: number): { bands: LayoutBand[]; columnCount: number } {
  if (lines.length === 0) return { bands: [], columnCount: 0 }
  if (splits.length === 0) {
    for (const line of lines) line.columnIndex = 0
    const map = new Map<number, LineSegment[]>([[0, lines]])
    return { bands: [{ kind: 'columns', columnCount: 1, linesByColumn: map }], columnCount: 1 }
  }

  const totalColumns = splits.length + 1
  const ordered = [...lines].sort((a, b) => a.logicalBaseline - b.logicalBaseline || a.logicalRect.x - b.logicalRect.x)
  const bands: LayoutBand[] = []
  let activeColumnBand: LayoutBand | null = null

  const flushColumnBand = (): void => {
    if (!activeColumnBand) return
    for (const colLines of activeColumnBand.linesByColumn.values()) {
      colLines.sort((a, b) => a.logicalBaseline - b.logicalBaseline || a.logicalRect.x - b.logicalRect.x)
    }
    bands.push(activeColumnBand)
    activeColumnBand = null
  }

  for (const line of ordered) {
    if (line.preClassifiedKind || isSpanningLine(line, splits, bodyFontSize)) {
      flushColumnBand()
      line.columnIndex = 0
      const prevBand = bands[bands.length - 1]
      const prevSpanLines = prevBand?.kind === 'spanning' ? prevBand.linesByColumn.get(0) : undefined
      const prevKind = prevSpanLines?.[0]?.preClassifiedKind
      if (
        prevBand?.kind === 'spanning' &&
        prevSpanLines &&
        prevKind === line.preClassifiedKind
      ) {
        prevSpanLines.push(line)
      } else {
        bands.push({
          kind: 'spanning',
          columnCount: totalColumns,
          linesByColumn: new Map([[0, [line]]])
        })
      }
    } else {
      const col = assignColumnIndex(line, splits)
      line.columnIndex = col
      if (!activeColumnBand) {
        activeColumnBand = { kind: 'columns', columnCount: totalColumns, linesByColumn: new Map() }
      }
      const list = activeColumnBand.linesByColumn.get(col)
      if (list) list.push(line)
      else activeColumnBand.linesByColumn.set(col, [line])
    }
  }
  flushColumnBand()

  // 将夹在页首/通栏带与非图表通栏正文带（如 Abstract 标题 + 通栏摘要正文）之间的孤立单栏短行合并为通栏带，
  // 防止全宽摘要前的左对齐标题误归入第 1 栏。
  const normalizedBands: LayoutBand[] = []
  for (let i = 0; i < bands.length; i += 1) {
    const band = bands[i]
    const prev = normalizedBands[normalizedBands.length - 1]
    const next = bands[i + 1]
    if (
      band.kind === 'columns' &&
      band.linesByColumn.size === 1 &&
      (!prev || prev.kind === 'spanning') &&
      next?.kind === 'spanning'
    ) {
      const bandLines = [...band.linesByColumn.values()][0] ?? []
      const nextSpanLines = next.linesByColumn.get(0) ?? []
      const nextIsProseSpanning =
        nextSpanLines.length > 0 && nextSpanLines.every(l => !l.preClassifiedKind)
      if (bandLines.length > 0 && bandLines.length <= 3 && nextIsProseSpanning) {
        for (const bl of bandLines) bl.columnIndex = 0
        normalizedBands.push({
          kind: 'spanning',
          columnCount: totalColumns,
          linesByColumn: new Map([[0, bandLines]])
        })
        continue
      }
    }
    normalizedBands.push(band)
  }

  return { bands: normalizedBands, columnCount: totalColumns }
}

function stripControlCharsAndWhitespace(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 32 || code === 127) continue
    out += text[i]
  }
  return out
}

function countProseWords(text: string, excludeWords?: ReadonlySet<string>): { total: number; long: number } {
  let total = 0
  let long = 0

  const cjkRuns = text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{2,}/g) ?? []
  total += cjkRuns.length
  long += cjkRuns.length

  const adjMarkerRe = /[0-9_^@α-ωΑ-Ωδλμσωθπφψ]/
  for (const match of text.matchAll(/[A-Za-z]+/g)) {
    const token = match[0]
    if (token.length < 2) continue
    if (!/[a-z]/.test(token)) continue
    const start = match.index ?? 0
    const end = start + token.length
    const prevChar = start > 0 ? text[start - 1] : ''
    const nextChar = end < text.length ? text[end] : ''
    if ((prevChar && adjMarkerRe.test(prevChar)) || (nextChar && adjMarkerRe.test(nextChar))) continue
    const lower = token.toLowerCase()
    if (MATH_FUNC_AND_GREEK_WORDS.has(lower)) continue
    if (excludeWords?.has(lower)) continue
    total += 1
    if (token.length >= 4) long += 1
  }

  return { total, long }
}

function touchesFractionBar(line: LineSegment, bars: readonly PageRect[]): boolean {
  if (bars.length === 0) return false
  const lr = line.logicalRect
  for (const bar of bars) {
    const overlapX = Math.min(lr.x + lr.width, bar.x + bar.width) - Math.max(lr.x, bar.x)
    if (overlapX < Math.min(lr.width, bar.width) * 0.4) continue
    const barCy = bar.y + bar.height / 2
    const gapY = barCy < lr.y ? lr.y - barCy : barCy > lr.y + lr.height ? barCy - (lr.y + lr.height) : 0
    if (gapY <= Math.max(line.em * 1.4, 8)) return true
  }
  return false
}

function isDominantNonBodyMathFont(line: LineSegment, bodyFontName: string, bodyFontSize: number): boolean {
  if (!bodyFontName || line.spans.length === 0 || line.isBold) return false
  if (bodyFontSize > 0 && line.em > bodyFontSize * 1.12 && !MATH_OP_TEST_RE.test(line.text)) return false
  let nonBodyChars = 0
  let totalChars = 0
  let mathFamilyChars = 0
  for (const sp of line.spans) {
    const len = sp.item.str.replace(/\s+/g, '').length
    if (len === 0) continue
    totalChars += len
    if (sp.item.fontName && sp.item.fontName !== bodyFontName) {
      nonBodyChars += len
      if (/symbol|cm[msre]x|math|stix|latinmodern-math/i.test(sp.item.fontFamily)) {
        mathFamilyChars += len
      }
    }
  }
  if (totalChars === 0 || nonBodyChars * 2 < totalChars) return false
  const prose = countProseWords(line.text)
  if (mathFamilyChars * 2 >= totalChars && prose.long <= 1) return true
  return prose.total <= 1 && prose.long === 0
}

function looksLikeFormulaLine(
  line: LineSegment,
  bodyFontSize = 0,
  hasEquationTag = Boolean(line.trailingEquationTag),
  bodyFontName = '',
  fractionBars: readonly PageRect[] = []
): boolean {
  if (hasEquationTag) {
    // 有 (1) 编号的行只要包含数学运算符或短表达式即判定公式
    const text = line.text.trim()
    if (MATH_OP_TEST_RE.test(text) || text.length <= 60) {
      return true
    }
  }
  const text = line.text.trim()
  if (!text) return false
  if (CAPTION_RE.test(text) || LIST_ITEM_RE.test(text) || NUMBERED_HEADING_RE.test(text)) return false

  const prose = countProseWords(text)
  const clauseProse = countProseWords(text, MATH_CLAUSE_WORDS)
  const hasFractionBar = touchesFractionBar(line, fractionBars)
  const hasNonBodyMathFont = isDominantNonBodyMathFont(line, bodyFontName, bodyFontSize)

  if (hasFractionBar && prose.long <= 1 && text.length <= 60) {
    return true
  }

  // 分段条件与优化约束行（如 subject to Ax ≤ b / x^2 + 1, if x > 0 / 0, otherwise）
  const isPiecewiseClause =
    text.length <= 65 &&
    clauseProse.total <= 1 &&
    clauseProse.long === 0 &&
    (/^\s*(?:[\d.+-]+\s*,\s*)?(?:otherwise|else|if\s+\S|where\s+\S|for\s+all\s+\S|subject\s+to\b|s\.t\.|minimize\b|maximize\b)/i.test(
      text
    ) ||
      (/,\s*(?:if|otherwise|else|for all)\b/i.test(text) && (MATH_OP_TEST_RE.test(text) || /\d/.test(text))))
  if (isPiecewiseClause) {
    return true
  }

  if (
    !hasEquationTag &&
    (clauseProse.total >= 3 || (clauseProse.total >= 2 && clauseProse.long >= 1))
  ) {
    return false
  }

  if (hasNonBodyMathFont && text.length <= 90) {
    return true
  }

  if (prose.total === 0) {
    const visible = stripControlCharsAndWhitespace(text)
    if (!visible || !/[A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(visible)) {
      return true
    }
    if (text.length <= 90 && (MATH_OP_TEST_RE.test(text) || /@[A-Z]\b/.test(text))) {
      return true
    }
    if (
      bodyFontSize > 0 &&
      line.em <= bodyFontSize * 0.8 &&
      text.length <= 6 &&
      /^[A-Z0-9\s,()[\]'.-]+$/.test(text) &&
      /[A-Z]/.test(text)
    ) {
      return true
    }
  }

  const ops = text.match(MATH_OP_RE) ?? []
  const opCount = ops.length
  const longWords = (text.match(/[A-Za-z]{4,}/g) ?? []).length
  const clauseLongWords = countProseWords(text, MATH_CLAUSE_WORDS).long
  if (opCount >= 2 && clauseLongWords <= 1 && longWords <= 3 && text.length <= 90) return true
  if (opCount >= 3 && opCount * 6 >= text.length && clauseLongWords <= 2 && longWords <= 4) return true
  if (
    /^[a-zA-Z0-9\s()[\],.+\-*/=<>^_|\\]{3,55}$/.test(text) &&
    longWords <= 1 &&
    (opCount >= 1 || (clauseProse.total === 0 && prose.total === 0 && /[+*/]/.test(text) && text.length <= 35))
  ) {
    return true
  }
  return false
}

function looksLikeHeadingLine(
  line: LineSegment,
  bodyFontSize: number,
  bodyFontName = '',
  fractionBars: readonly PageRect[] = []
): boolean {
  const text = line.text.trim()
  if (!text || CAPTION_RE.test(text) || looksLikeFormulaLine(line, bodyFontSize, Boolean(line.trailingEquationTag), bodyFontName, fractionBars)) {
    return false
  }
  if (!/[A-Za-z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text)) return false
  if (/^(?:[•●▪◦‣–—-]\s+|\[\d+\]\s*|\(\d+\)\s+|\([a-zA-Z]\)\s+)/.test(text)) return false
  if (line.em >= bodyFontSize * 1.12 && text.length <= 160 && !/[.?!。？！]$/.test(text)) return true
  if (
    (SUBSECTION_HEADING_RE.test(text) || (NUMBERED_HEADING_RE.test(text) && line.em >= bodyFontSize * 1.05)) &&
    text.length <= 120 &&
    !/[.?!。？！,;]$/.test(text) &&
    line.em >= bodyFontSize * 0.98
  ) {
    return true
  }
  if (line.isBold && text.length <= 120) {
    if (NUMBERED_HEADING_RE.test(text) || STANDARD_HEADING_RE.test(text)) return true
    if (!/[.?!。？！]$/.test(text) && text.split(/\s+/).length <= 14) return true
  }
  if (STANDARD_HEADING_RE.test(text) && line.em >= bodyFontSize * 0.98) return true
  return false
}

function hasHorizontalRuleBetweenRows(
  prevRow: VisualRow,
  nextRow: VisualRow,
  rules: readonly PageRect[],
  colLeft: number,
  colRight: number
): boolean {
  if (rules.length === 0) return false
  const topBound = prevRow.baseline - 1
  const bottomBound = nextRow.rect.y + nextRow.rect.height * 0.5
  const spanWidth = Math.max(1, colRight - colLeft)
  for (const r of rules) {
    const ry = r.y + r.height / 2
    if (ry < topBound || ry > bottomBound) continue
    const overlapX = Math.min(colRight, r.x + r.width) - Math.max(colLeft, r.x)
    if (overlapX >= Math.min(r.width, spanWidth) * 0.45) return true
  }
  return false
}

function classifyVisualRows(
  rows: VisualRow[],
  colWidth: number,
  typicalStep: number,
  bodyFontSize: number,
  bodyFontName: string,
  logicalHints: PageGraphicHints | null
): void {
  const tableRegions = logicalHints?.tableRuleRegions ?? []
  const imageRects = logicalHints?.imageRects ?? []
  const diagramRects = (logicalHints?.vectorDiagramRects ?? []).filter(
    diag => !tableRegions.some(tr => rectOverlapArea(diag, tr) >= diag.width * diag.height * 0.7)
  )
  const fractionBars = logicalHints?.fractionBars ?? []

  // Pass 1: 确定 caption、跨栏预标记以及图形框表线匹配
  const rawMultiCellFlags = rows.map(row => isTabularMultiCellRow(row))
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const firstText = row.segments[0]?.text.trim() ?? ''
    if (row.segments.some(s => s.preClassifiedKind === 'table')) {
      row.preKind = 'table'
      continue
    }
    if (row.segments.some(s => s.preClassifiedKind === 'figure')) {
      row.preKind = 'figure'
      continue
    }
    if (CAPTION_RE.test(firstText)) {
      row.preKind = 'caption'
      continue
    }
    const inTableRule = tableRegions.some(reg => isRectInsideRegion(row.rect, reg, 4))
    if (inTableRule) {
      const longProseSingle = row.segments.length === 1 && countProseWords(row.segments[0].text).total >= 10
      if (!longProseSingle) {
        row.preKind = 'table'
        continue
      }
    }
  }

  // Pass 2: 无图形表线时的规则多格表聚类（连续 >= 2 行多格表行，或紧邻 Table 表注的多格行）
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].preKind || !rawMultiCellFlags[i]) continue
    let j = i
    while (j + 1 < rows.length) {
      if (rows[j + 1].preKind === 'caption') break
      if (rows[j + 1].baseline - rows[j].baseline > Math.max(typicalStep * 2.4, bodyFontSize * 3.2)) break
      if (rawMultiCellFlags[j + 1]) {
        j += 1
        continue
      }
      // 允许表行之间夹 1 行窄跨列子表头/换行单元（下一行仍是 multiCell）
      if (
        j + 2 < rows.length &&
        !rows[j + 1].preKind &&
        rawMultiCellFlags[j + 2] &&
        countProseWords(rows[j + 1].text).total <= 6 &&
        rows[j + 1].rect.width <= colWidth * 0.92 &&
        rows[j + 2].baseline - rows[j + 1].baseline <= Math.max(typicalStep * 2.4, bodyFontSize * 3.2)
      ) {
        j += 2
        continue
      }
      break
    }

    const prevCaption = i > 0 && rows[i - 1].preKind === 'caption' ? rows[i - 1].text : ''
    const followsTableCaption = /^(?:Table|Tab\.|表)\b/i.test(prevCaption)
    if (j > i || (followsTableCaption && (rows[i].segments.length >= 3 || rawMultiCellFlags[i]))) {
      for (let k = i; k <= j; k += 1) {
        if (!rows[k].preKind) rows[k].preKind = 'table'
      }
    }
    i = j
  }

  // Pass 3: 栅格图 & 矢量图区域内文字标注归为 figure（防止带框多行左对齐正文误伤）
  for (const diagRect of diagramRects) {
    const insideIndices: number[] = []
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i].preKind) continue
      if (isRectInsideRegion(rows[i].rect, diagRect, 3)) {
        insideIndices.push(i)
      }
    }
    if (insideIndices.length === 0) continue
    const looksLikeProseBox =
      insideIndices.length >= 2 &&
      insideIndices.every(idx => rows[idx].segments.length === 1 && countProseWords(rows[idx].text).total >= 6) &&
      insideIndices.every(
        idx => Math.abs(rows[idx].rect.x - rows[insideIndices[0]].rect.x) <= 6 && rows[idx].rect.width >= diagRect.width * 0.72
      ) &&
      insideIndices.some(idx => SENTENCE_TERMINAL_RE.test(rows[idx].text.trim()))
    if (!looksLikeProseBox) {
      for (const idx of insideIndices) {
        rows[idx].preKind = 'figure'
      }
    }
  }

  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].preKind) continue
    if (imageRects.some(img => isRectInsideRegion(rows[i].rect, img, 3))) {
      rows[i].preKind = 'figure'
    }
  }

  // Pass 4: 纯文本兜底——紧邻 Figure/Fig./Chart/Scheme 图注上方离散短标签标注
  for (let c = 1; c < rows.length; c += 1) {
    if (rows[c].preKind !== 'caption') continue
    if (!/^(?:Fig\.|Figure|Chart|Scheme|图)\b/i.test(rows[c].text.trim())) continue
    const candidateIndices: number[] = []
    let cursorY = rows[c].baseline
    for (let r = c - 1; r >= 0; r -= 1) {
      if (rows[r].preKind) break
      if (cursorY - rows[r].baseline > Math.max(typicalStep * 2.8, bodyFontSize * 4)) break
      const seg = rows[r].segments[0]
      const prose = countProseWords(rows[r].text)
      const looksLikeHeading =
        rows[r].segments.length === 1 && looksLikeHeadingLine(seg, bodyFontSize, bodyFontName, fractionBars)
      const isLeftAlignedProseSentence =
        rows[r].segments.length === 1 && SENTENCE_TERMINAL_RE.test(rows[r].text.trim()) && prose.total >= 4
      if (looksLikeHeading || isLeftAlignedProseSentence) break
      const isShortScattered =
        (rows[r].segments.length >= 2 && prose.total <= 8) ||
        (rows[r].segments.length === 1 && rows[r].rect.width < colWidth * 0.65 && prose.total <= 5)
      if (!isShortScattered) break
      candidateIndices.push(r)
      cursorY = rows[r].baseline
    }
    if (candidateIndices.length >= 2) {
      const xs = candidateIndices.flatMap(idx => rows[idx].segments.map(s => s.logicalRect.x))
      const xSpread = Math.max(...xs) - Math.min(...xs)
      const hasMultiSeg = candidateIndices.some(idx => rows[idx].segments.length >= 2)
      if (hasMultiSeg || xSpread >= bodyFontSize * 2.5) {
        for (const idx of candidateIndices) {
          rows[idx].preKind = 'figure'
        }
      }
    }
  }
}

function refineColumnDraftBlocks(
  blocks: DraftBlock[],
  colWidth: number,
  bodyFontSize: number,
  bodyFontName: string,
  fractionBars: readonly PageRect[]
): DraftBlock[] {
  if (blocks.length === 0) return blocks

  // 1. 夹在两个公式块之间或同处分数线旁的极短分式分子/分母块回并入公式块
  const merged = [...blocks]
  let idx = 0
  while (idx < merged.length) {
    const cur = merged[idx]
    if (cur.kind !== 'formula') {
      idx += 1
      continue
    }

    if (idx + 2 < merged.length && merged[idx + 2].kind === 'formula') {
      const mid = merged[idx + 1]
      if (mid.kind !== 'heading' && mid.kind !== 'caption' && mid.kind !== 'list-item' && mid.kind !== 'table' && mid.kind !== 'figure') {
        const curBottom = Math.max(...cur.lines.map(l => l.logicalRect.y + l.logicalRect.height))
        const midTop = Math.min(...mid.lines.map(l => l.logicalRect.y))
        const midBottom = Math.max(...mid.lines.map(l => l.logicalRect.y + l.logicalRect.height))
        const nextTop = Math.min(...merged[idx + 2].lines.map(l => l.logicalRect.y))
        const midRect = unionRects(mid.lines.map(l => l.logicalRect))
        const midText = mid.lines.map(l => l.text).join(' ')
        const midProse = countProseWords(midText, MATH_CLAUSE_WORDS)
        if (
          midTop - curBottom <= bodyFontSize * 2.2 &&
          nextTop - midBottom <= bodyFontSize * 2.2 &&
          midRect.width < colWidth * 0.55 &&
          midProse.total <= 2 &&
          midProse.long === 0
        ) {
          cur.lines = [...cur.lines, ...mid.lines, ...merged[idx + 2].lines]
          merged.splice(idx + 1, 2)
          continue
        }
      }
    }

    if (idx + 1 < merged.length) {
      const nxt = merged[idx + 1]
      if (
        nxt.kind === 'paragraph' &&
        nxt.lines.length <= 2 &&
        nxt.lines.some(l => touchesFractionBar(l, fractionBars)) &&
        countProseWords(nxt.lines.map(l => l.text).join(' '), MATH_CLAUSE_WORDS).long <= 1
      ) {
        cur.lines = [...cur.lines, ...nxt.lines]
        merged.splice(idx + 1, 1)
        continue
      }
    }

    idx += 1
  }

  // 2. 缩进多行公式块整体升级（允许偶发短条件/变量行共存）
  for (const blk of merged) {
    if (blk.kind !== 'paragraph' || blk.lines.length < 2) continue
    const formulaCount = blk.lines.filter(l =>
      looksLikeFormulaLine(l, bodyFontSize, Boolean(l.trailingEquationTag), bodyFontName, fractionBars)
    ).length
    if (formulaCount / blk.lines.length < 0.6) continue
    const combinedText = blk.lines.map(l => l.text).join(' ')
    const remainingProse = countProseWords(combinedText, MATH_CLAUSE_WORDS)
    const minLeft = Math.min(...blk.lines.map(l => l.logicalRect.x))
    const hasIndentOrOp = minLeft >= bodyFontSize * 1.1 || (combinedText.match(MATH_OP_RE) ?? []).length >= blk.lines.length
    if (hasIndentOrOp && remainingProse.total <= blk.lines.length * 1.2 && remainingProse.long <= 1) {
      blk.kind = 'formula'
    }
  }

  return merged
}

function estimateColumnBodyMargins(
  visualRows: readonly VisualRow[],
  bodyFontSize: number
): { bodyColLeft: number; bodyColRight: number; bodyColWidth: number } {
  const candidates = visualRows.filter(
    r =>
      r.preKind !== 'table' &&
      r.preKind !== 'figure' &&
      r.preKind !== 'formula' &&
      !r.hasTrailingEquationTag &&
      Math.abs(r.em - bodyFontSize) <= bodyFontSize * 0.25
  )
  const pool = candidates.length >= 2 ? candidates : visualRows
  const bucketSize = 1.5
  const buckets = new Map<number, number[]>()

  for (const r of pool) {
    const key = Math.round(r.rect.x / bucketSize)
    const list = buckets.get(key)
    if (list) list.push(r.rect.x)
    else buckets.set(key, [r.rect.x])
  }

  const minBucketCount = Math.max(2, Math.floor(pool.length * 0.14))
  let bodyColLeft: number | null = null
  const sortedKeys = [...buckets.keys()].sort((a, b) => a - b)
  for (const k of sortedKeys) {
    const xs = buckets.get(k)!
    if (xs.length >= minBucketCount) {
      bodyColLeft = xs.reduce((s, v) => s + v, 0) / xs.length
      break
    }
  }
  if (bodyColLeft === null) {
    bodyColLeft = Math.min(...pool.map(r => r.rect.x))
  }

  const rightEdges = pool.map(r => r.rect.x + r.rect.width).sort((a, b) => a - b)
  const bodyColRight =
    rightEdges.length >= 8 ? quantileSorted(rightEdges, 0.85) : rightEdges[rightEdges.length - 1]
  const bodyColWidth = Math.max(1, bodyColRight - bodyColLeft)
  return { bodyColLeft, bodyColRight, bodyColWidth }
}

/** 识别 LaTeX \paragraph{...} / 论文粗体引导段首（如 `ScaleStore.` / `Challenges.` 后接常规非粗体正文）。 */
function startsWithBoldRunInHeading(line: LineSegment): boolean {
  if (line.spans.length < 2) return false
  const fullTrimmed = line.text.trim()
  if (!fullTrimmed || CAPTION_RE.test(fullTrimmed) || NUMBERED_HEADING_RE.test(fullTrimmed)) return false

  let boldChars = ''
  let boldEndIdx = -1
  for (let i = 0; i < line.spans.length; i += 1) {
    const sp = line.spans[i]
    const sText = sp.item.str
    if (!sp.item.isBold) break
    boldChars += (boldChars && !boldChars.endsWith(' ') && !sText.startsWith(' ') ? ' ' : '') + sText.trim()
    boldEndIdx = i
    if (boldChars.length > 64) return false
  }
  if (boldEndIdx < 0 || boldEndIdx >= line.spans.length - 1) return false

  let leadRun = boldChars.trim()
  let restStart = boldEndIdx + 1
  if (!/[.:]$/.test(leadRun) && restStart < line.spans.length) {
    const punctSpan = line.spans[restStart].item.str.trim()
    if (punctSpan === '.' || punctSpan === ':') {
      leadRun += punctSpan
      restStart += 1
    }
  }
  if (!/[.:]$/.test(leadRun)) return false

  const leadLower = leadRun.toLowerCase()
  if (ABBREVIATIONS.has(leadLower)) return false
  const leadWords = leadRun.replace(/[.:]+$/, '').trim().split(/\s+/).filter(Boolean)
  if (leadWords.length === 0 || leadWords.length > 8) return false

  const restText = line.spans
    .slice(restStart)
    .map(s => s.item.str)
    .join(' ')
    .trim()
  return countProseWords(restText).total >= 2
}

function groupLinesIntoBlocks(
  lines: readonly LineSegment[],
  columnIndex: number,
  bodyFontSize: number,
  bodyFontName = '',
  logicalHints: PageGraphicHints | null = null
): DraftBlock[] {
  if (lines.length === 0) return []
  const visualRows = buildVisualRows(lines)
  const lineGaps: number[] = []
  for (let i = 1; i < visualRows.length; i += 1) {
    const g = visualRows[i].baseline - visualRows[i - 1].baseline
    if (g > 0 && g < bodyFontSize * 2.5) lineGaps.push(g)
  }
  const typicalStep = lineGaps.length > 0
    ? weightedMedian(lineGaps.map(v => ({ value: v, weight: 1 })))
    : bodyFontSize * 1.3

  const colLeft = Math.min(...lines.map(l => l.logicalRect.x))
  const colRight = Math.max(...lines.map(l => l.logicalRect.x + l.logicalRect.width))
  const initialColWidth = Math.max(1, colRight - colLeft)
  const fractionBars = logicalHints?.fractionBars ?? []
  const horizontalRules = logicalHints?.horizontalRules ?? []

  classifyVisualRows(visualRows, initialColWidth, typicalStep, bodyFontSize, bodyFontName, logicalHints)

  const { bodyColLeft, bodyColRight, bodyColWidth } = estimateColumnBodyMargins(visualRows, bodyFontSize)
  const colWidth = bodyColWidth

  const groupUnits: VisualRow[] = []
  for (const row of visualRows) {
    if (
      row.preKind === 'table' ||
      row.preKind === 'figure' ||
      row.preKind === 'caption' ||
      row.segments.length <= 1
    ) {
      groupUnits.push(row)
      continue
    }
    if (
      row.segments.length === 2 &&
      (row.isBold || row.em >= bodyFontSize * 1.05) &&
      /^(?:\d+(?:\.\d+)*\.?|[IVXLCDM]+\.)$/.test(row.segments[0].text.trim()) &&
      row.segments[1].logicalRect.x - (row.segments[0].logicalRect.x + row.segments[0].logicalRect.width) <=
        Math.max(row.em * 3, 28)
    ) {
      groupUnits.push({
        ...row,
        segments: [buildLineSegment(row.segments.flatMap(s => s.spans.map(sp => sp.item)))]
      })
      continue
    }
    for (const seg of row.segments) {
      groupUnits.push({
        segments: [seg],
        rect: seg.logicalRect,
        baseline: seg.logicalBaseline,
        em: seg.em,
        isBold: seg.isBold,
        text: seg.text.trim(),
        hasTrailingEquationTag: Boolean(seg.trailingEquationTag),
        preKind: row.preKind
      })
    }
  }

  const blocks: DraftBlock[] = []
  let currentRows: VisualRow[] = [groupUnits[0]]

  const classifyGroup = (group: VisualRow[]): LayoutBlockKind => {
    if (group.some(r => r.preKind === 'table')) return 'table'
    if (group.some(r => r.preKind === 'figure')) return 'figure'
    const allSegs = group.flatMap(r => r.segments)
    const firstText = allSegs[0].text.trim()
    if (CAPTION_RE.test(firstText)) return 'caption'
    if (allSegs.every(l => looksLikeFormulaLine(l, bodyFontSize, Boolean(l.trailingEquationTag), bodyFontName, fractionBars))) {
      return 'formula'
    }
    if (
      allSegs.length <= 3 &&
      allSegs.every(l => looksLikeHeadingLine(l, bodyFontSize, bodyFontName, fractionBars))
    ) {
      return 'heading'
    }
    if (LIST_ITEM_RE.test(firstText)) return 'list-item'
    return 'paragraph'
  }

  const flush = (): void => {
    if (currentRows.length === 0) return
    const kind = classifyGroup(currentRows)
    const groupLines = currentRows.flatMap(r => r.segments)
    const fontSize = weightedMedian(groupLines.map(l => ({ value: l.em, weight: Math.max(1, l.text.length) })))
    const boldCount = groupLines.filter(l => l.isBold).length
    blocks.push({
      kind,
      columnIndex,
      lines: groupLines,
      fontSize,
      isBold: boldCount * 2 >= groupLines.length
    })
    currentRows = []
  }

  for (let i = 1; i < groupUnits.length; i += 1) {
    const prevRow = currentRows[currentRows.length - 1]
    const nextRow = groupUnits[i]
    const prevKindHint = classifyGroup(currentRows)
    const prevIsSpecial = prevKindHint === 'table' || prevKindHint === 'figure'
    const nextIsSpecial = nextRow.preKind === 'table' || nextRow.preKind === 'figure'

    if (prevIsSpecial || nextIsSpecial) {
      const sameSpecial = prevKindHint === nextRow.preKind &&
        nextRow.baseline - prevRow.baseline <= Math.max(typicalStep * 2.8, bodyFontSize * 3.8)
      if (!sameSpecial) flush()
      currentRows.push(nextRow)
      continue
    }

    const prevSeg = prevRow.segments[prevRow.segments.length - 1]
    const nextSeg = nextRow.segments[0]
    const nextTrimmed = nextSeg.text.trim()
    const step = nextRow.baseline - prevRow.baseline
    const nextIsFormula = nextRow.segments.every(l =>
      looksLikeFormulaLine(l, bodyFontSize, Boolean(l.trailingEquationTag), bodyFontName, fractionBars)
    )
    const nextIsHeading = nextRow.segments.every(l =>
      looksLikeHeadingLine(l, bodyFontSize, bodyFontName, fractionBars)
    )
    const nextIsCaption = nextRow.preKind === 'caption' || CAPTION_RE.test(nextTrimmed)
    const nextStartsInlineCitation = /^\[\d+(?:\s*[-–—,]\s*\d+)*\][.,;:]/.test(nextTrimmed)
    const nextIsList =
      LIST_ITEM_RE.test(nextTrimmed) &&
      !(nextStartsInlineCitation && prevKindHint === 'paragraph' && !SENTENCE_TERMINAL_RE.test(prevSeg.text.trim()))

    const bothFormula = prevKindHint === 'formula' && nextIsFormula && !nextIsCaption && !nextIsHeading
    const fontJump = !bothFormula && Math.abs(nextRow.em - prevRow.em) >= Math.max(prevRow.em, nextRow.em) * 0.16
    const largeVerticalGap = bothFormula
      ? step > Math.max(typicalStep * 2.1, bodyFontSize * 2.6)
      : step > Math.max(typicalStep * 1.38, Math.max(prevRow.em, nextRow.em) * 1.72)
    const moderateParagraphGap =
      lineGaps.length >= 2 &&
      prevKindHint === 'paragraph' &&
      !nextIsFormula &&
      SENTENCE_TERMINAL_RE.test(prevRow.text.trim()) &&
      step > Math.max(typicalStep * 1.24, Math.max(prevRow.em, nextRow.em) * 1.44)
    const captionToBodyBreak =
      prevKindHint === 'caption' &&
      !nextIsCaption &&
      SENTENCE_TERMINAL_RE.test(prevRow.text.trim()) &&
      step > Math.max(typicalStep * 1.15, prevRow.em * 1.35)
    const boldSwitch =
      (prevRow.isBold !== nextRow.isBold && (prevKindHint === 'heading' || nextIsHeading)) ||
      (prevKindHint === 'caption' && prevRow.isBold && !nextRow.isBold && SENTENCE_TERMINAL_RE.test(prevRow.text.trim()))
    const ruleBreak = hasHorizontalRuleBetweenRows(prevRow, nextRow, horizontalRules, colLeft, colRight)
    const indentOffset = nextRow.rect.x - bodyColLeft
    const indentedStart =
      (prevKindHint === 'paragraph' || prevKindHint === 'list-item') &&
      !nextIsFormula &&
      indentOffset >= Math.max(bodyFontSize * 0.65, 5.5) &&
      indentOffset <= Math.min(36, bodyFontSize * 3.5) &&
      (prevRow.rect.x + prevRow.rect.width < bodyColRight - colWidth * 0.14 || SENTENCE_TERMINAL_RE.test(prevRow.text.trim()))
    const boldRunInStart =
      (prevKindHint === 'paragraph' || prevKindHint === 'list-item') &&
      !nextIsFormula &&
      !nextIsHeading &&
      startsWithBoldRunInHeading(nextSeg) &&
      (SENTENCE_TERMINAL_RE.test(prevRow.text.trim()) ||
        prevRow.rect.x + prevRow.rect.width < bodyColRight - colWidth * 0.12 ||
        step >= typicalStep * 1.08)
    const shortLineBreak =
      prevKindHint === 'paragraph' &&
      prevRow.rect.width < colWidth * 0.72 &&
      SENTENCE_TERMINAL_RE.test(prevRow.text.trim()) &&
      !nextIsFormula &&
      /^[A-Z\u4e00-\u9fff0-9"(\[]/.test(nextTrimmed)

    const horizOverlapOnSameRow =
      Math.min(prevRow.rect.x + prevRow.rect.width, nextRow.rect.x + nextRow.rect.width) -
      Math.max(prevRow.rect.x, nextRow.rect.x)
    const horizGapOnSameRow = Math.max(
      0,
      nextRow.rect.x - (prevRow.rect.x + prevRow.rect.width),
      prevRow.rect.x - (nextRow.rect.x + nextRow.rect.width)
    )
    const sameBaselineHorizSplit =
      Math.abs(step) <= Math.min(prevRow.em, nextRow.em) * 0.45 &&
      horizOverlapOnSameRow <= 0 &&
      horizGapOnSameRow > Math.max(bodyFontSize * 1.2, 10)

    const prevIsHeading = prevKindHint === 'heading'
    const nextStartsDistinctHeading =
      nextIsHeading &&
      (NUMBERED_HEADING_RE.test(nextTrimmed) ||
        STANDARD_HEADING_RE.test(nextTrimmed) ||
        (prevIsHeading && Math.abs(nextRow.em - prevRow.em) >= Math.max(prevRow.em, nextRow.em) * 0.1))

    const shouldBreak =
      sameBaselineHorizSplit ||
      fontJump ||
      largeVerticalGap ||
      moderateParagraphGap ||
      captionToBodyBreak ||
      boldSwitch ||
      ruleBreak ||
      nextIsCaption ||
      (nextIsList && !nextIsHeading) ||
      nextIsFormula !== (prevKindHint === 'formula') ||
      nextIsHeading !== prevIsHeading ||
      nextStartsDistinctHeading ||
      indentedStart ||
      boldRunInStart ||
      shortLineBreak

    if (shouldBreak) flush()
    currentRows.push(nextRow)
  }
  flush()

  return refineColumnDraftBlocks(blocks, colWidth, bodyFontSize, bodyFontName, fractionBars)
}

function shouldKeepTrailingHyphen(lineTextBeforeHyphen: string): boolean {
  const match = lineTextBeforeHyphen.match(/([A-Za-z-]+)$/)
  if (!match) return false
  const tail = match[1].toLowerCase()
  if (tail.includes('-')) {
    const parts = tail.split('-').filter(Boolean)
    const lastPart = parts[parts.length - 1] ?? ''
    return PRESERVED_HYPHEN_PREFIXES.has(lastPart) || parts.length >= 2
  }
  return PRESERVED_HYPHEN_PREFIXES.has(tail)
}

function assembleLinesText(lines: readonly LineSegment[]): { text: string; contributions: LineContribution[] } {
  let text = ''
  const contributions: LineContribution[] = []
  let suppressNextJoinSpace = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    let lineText = line.text.trim()

    if (i > 0 && text.length > 0 && !suppressNextJoinSpace) {
      const prevChar = text[text.length - 1]
      const nextChar = lineText[0] ?? ''
      if (!(CJK_CHAR_RE.test(prevChar) && CJK_CHAR_RE.test(nextChar))) {
        text += ' '
      }
    }
    suppressNextJoinSpace = false

    if (i < lines.length - 1) {
      const nextText = lines[i + 1].text.trim()
      const hyphenMatch = lineText.match(/^(.*[A-Za-z])([-\u00AD\u2010])$/)
      if (hyphenMatch && /^[a-z]/.test(nextText)) {
        const stem = hyphenMatch[1]
        if (hyphenMatch[2] === '-' && shouldKeepTrailingHyphen(stem)) {
          lineText = `${stem}-`
        } else {
          lineText = stem
        }
        suppressNextJoinSpace = true
      }
    }

    const blockStart = text.length
    text += lineText
    const blockEnd = text.length
    contributions.push({ line, blockStart, blockEnd, lineTextLength: line.text.length })
  }

  return { text, contributions }
}

function isProtectedPeriod(text: string, dotIndex: number): boolean {
  const before = text.slice(Math.max(0, dotIndex - 20), dotIndex + 1)
  const lowerBefore = before.toLowerCase()

  // 1. 常见学术缩写
  for (const abbr of ABBREVIATIONS) {
    if (lowerBefore.endsWith(abbr)) {
      const boundaryIdx = lowerBefore.length - abbr.length - 1
      if (boundaryIdx < 0 || !/[a-z0-9]/.test(lowerBefore[boundaryIdx])) return true
    }
  }

  // 2. 小数/版本号/节号（点前后都是数字，如 3.14, 1.2.3, v0.1.0）
  const prevChar = text[dotIndex - 1] ?? ''
  const nextChar = text[dotIndex + 1] ?? ''
  if (/\d/.test(prevChar) && /\d/.test(nextChar)) return true

  // 3. 省略号 ...
  if (prevChar === '.' || nextChar === '.') return true

  // 4. 姓名首字母或单字母简称，如 "J. Smith" 或 "A. B."
  if (/^[A-Z]$/.test(prevChar) && (dotIndex - 2 < 0 || /[\s(\[]/.test(text[dotIndex - 2]))) {
    if (/^\s+[A-Z]/.test(text.slice(dotIndex + 1))) return true
  }

  // 5. 多段缩写如 U.S.A. / e.g. / i.e. 中间点号，紧接非空白字母
  if (/[A-Za-z]/.test(prevChar) && /[A-Za-z0-9]/.test(nextChar)) return true

  // 6. Fig. 1 / Eq. (2) / Tab. II / Sec. 3 等后接编号
  if (/(?:^|[\s(\[])(?:fig|figs|eq|eqs|tab|tabs|sec|secs|ref|refs|vol|no|nos|pp|art|ch)\.$/.test(lowerBefore)) {
    if (/^\s*(?:\(?\d+|[IVXLCDM]+\b)/.test(text.slice(dotIndex + 1))) return true
  }

  // 7. 段首或列表项开头的序号（如 "1. Item" 或 "II. Background"）
  if (/^\s*(?:\d+(?:\.\d+)*|[IVXLCDM]+|[A-Za-z])\.$/.test(text.slice(0, dotIndex + 1))) {
    return true
  }

  return false
}

function splitAcademicSentences(text: string): RawSentenceSlice[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  const leadingOffset = text.indexOf(trimmed)
  const slices: RawSentenceSlice[] = []
  let start = leadingOffset
  const endLimit = leadingOffset + trimmed.length

  const pushSlice = (rawEnd: number): void => {
    const sliceRaw = text.slice(start, rawEnd)
    const trimLeft = sliceRaw.search(/\S/)
    if (trimLeft === -1) {
      start = rawEnd
      return
    }
    const trimRight = sliceRaw.trimEnd().length
    const absStart = start + trimLeft
    const absEnd = start + trimRight
    slices.push({
      text: text.slice(absStart, absEnd),
      startOffset: absStart,
      endOffset: absEnd
    })
    start = rawEnd
  }

  for (let i = start; i < endLimit; i += 1) {
    const ch = text[i]
    if (ch === '。' || ch === '？' || ch === '！') {
      let closePos = i + 1
      while (closePos < endLimit && /[”’"')\]\u201d\u2019]/.test(text[closePos])) {
        closePos += 1
      }
      pushSlice(closePos)
      i = closePos - 1
      continue
    }

    if (ch === '.' || ch === '?' || ch === '!') {
      if (ch === '.' && isProtectedPeriod(text, i)) continue
      let closePos = i + 1
      // 允许句末标点紧跟引号、括号及引用方括号如 "[1]" 或 "[1, 2]"
      while (closePos < endLimit) {
        if (/^["')\u201d\u2019]/.test(text[closePos])) {
          closePos += 1
        } else if (text[closePos] === '[') {
          const refClose = text.indexOf(']', closePos)
          if (refClose !== -1 && refClose - closePos <= 16) {
            closePos = refClose + 1
          } else {
            break
          }
        } else {
          break
        }
      }
      if (closePos >= endLimit) break
      const after = text.slice(closePos)
      const nextTokenMatch = after.match(/^\s+([A-Za-z0-9\u4e00-\u9fff"'\u201c\u2018(\[])/)
      const nextImmediatelyCjk = CJK_CHAR_RE.test(text[closePos])
      if (nextTokenMatch || nextImmediatelyCjk) {
        const leadChar = nextTokenMatch ? nextTokenMatch[1] : text[closePos]
        // 若后面紧跟明显小写词，只在问号/感叹号或此前有完整句子长度时才切句；常规英文句首为大写/数字/引号/CJK
        if (ch !== '.' || !/^[a-z]/.test(leadChar)) {
          pushSlice(closePos)
          i = closePos - 1
        }
      }
    }
  }

  if (start < endLimit) {
    pushSlice(endLimit)
  }

  return slices
}

function projectSliceRects(
  contributions: readonly LineContribution[],
  sliceStart: number,
  sliceEnd: number,
  geometry: PageGeometry | null,
  pageNumber: number
): SentenceFragment[] {
  const fragments: SentenceFragment[] = []
  for (const contrib of contributions) {
    const overlapStart = Math.max(sliceStart, contrib.blockStart)
    const overlapEnd = Math.min(sliceEnd, contrib.blockEnd)
    if (overlapEnd <= overlapStart) continue

    const line = contrib.line
    const rawTrimLeft = line.text.search(/\S/)
    const baseOffsetInLine = rawTrimLeft === -1 ? 0 : rawTrimLeft
    const localStart = overlapStart - contrib.blockStart + baseOffsetInLine
    const localEnd = overlapEnd - contrib.blockStart + baseOffsetInLine
    const textSlice = line.text.slice(localStart, localEnd).trim()

    // 若整行基本都属于该句，直接复用整行精确矩形（含 trailingEquationTag 若为公式）
    const coversWholeLine = localStart <= baseOffsetInLine + 1 && localEnd >= line.text.trimEnd().length - 1
    if (coversWholeLine || !geometry || line.spans.length === 0) {
      const displayRects = [line.displayRect]
      const pdfRects = [line.pdfRect]
      if (line.trailingEquationTag && coversWholeLine) {
        displayRects.push(line.trailingEquationTag.displayRect)
        pdfRects.push(line.trailingEquationTag.pdfRect)
      }
      fragments.push({
        pageNumber,
        columnIndex: line.columnIndex,
        rect: unionRects(pdfRects),
        displayRect: unionRects(displayRects),
        textSlice
      })
      continue
    }

    const spanDisplayRects: PageRect[] = []
    const spanPdfRects: PageRect[] = []
    for (const span of line.spans) {
      const sStartChar = Math.max(localStart, span.startInLine)
      const sEndChar = Math.min(localEnd, span.endInLine)
      if (sEndChar <= sStartChar) continue
      const len = Math.max(1, span.endInLine - span.startInLine)
      if (sStartChar <= span.startInLine && sEndChar >= span.endInLine) {
        spanDisplayRects.push(span.item.displayRect)
        spanPdfRects.push(span.item.pdfRect)
      } else {
        const s0 = ((sStartChar - span.startInLine) / len) * span.item.vw
        const s1 = ((sEndChar - span.startInLine) / len) * span.item.vw
        const sliced = buildItemRectsFromSubAdvance(span.item, geometry, s0, s1)
        spanDisplayRects.push(sliced.displayRect)
        spanPdfRects.push(sliced.pdfRect)
      }
    }
    if (spanPdfRects.length > 0) {
      fragments.push({
        pageNumber,
        columnIndex: line.columnIndex,
        rect: unionRects(spanPdfRects),
        displayRect: unionRects(spanDisplayRects),
        textSlice
      })
    } else {
      fragments.push({
        pageNumber,
        columnIndex: line.columnIndex,
        rect: line.pdfRect,
        displayRect: line.displayRect,
        textSlice
      })
    }
  }
  return fragments
}

function canMergeCrossColumnBlocks(prev: DraftBlock, next: DraftBlock, fullTextPrev: string, fullTextNext: string, bodyFontSize: number): boolean {
  if (prev.kind !== 'paragraph' || next.kind !== 'paragraph') return false
  if (prev.columnIndex <= 0 || next.columnIndex !== prev.columnIndex + 1) return false
  const prevTrimmed = fullTextPrev.trimEnd()
  const nextTrimmed = fullTextNext.trimStart()
  if (!prevTrimmed || !nextTrimmed) return false

  // 前栏末尾不能已经是完整句终点（允许行尾连字符或未完成逗号/词语）
  if (SENTENCE_TERMINAL_RE.test(prevTrimmed)) return false

  // 后栏第一行不能有明显首行缩进（相比后栏主体左边距）
  if (next.lines.length >= 2) {
    const colMinX = Math.min(...next.lines.map(l => l.logicalRect.x))
    if (next.lines[0].logicalRect.x - colMinX >= bodyFontSize * 0.85) return false
  }

  return /^[a-z,;)\]\u4e00-\u9fff]/.test(nextTrimmed) || prevTrimmed.endsWith('-')
}

function mergeSentenceFromTwoBlocks(
  leftBlock: AnalyzedBlock,
  rightBlock: AnalyzedBlock,
  leftTailText: string,
  rightHeadText: string,
  leftFragments: SentenceFragment[],
  rightFragments: SentenceFragment[],
  pageNumber: number
): AnalyzedSentence {
  const trimmedLeft = leftTailText.trimEnd()
  const trimmedRight = rightHeadText.trimStart()
  let combinedText: string
  const hyphenMatch = trimmedLeft.match(/^(.*[A-Za-z])([-\u00AD\u2010])$/)
  if (hyphenMatch && /^[a-z]/.test(trimmedRight)) {
    const stem = hyphenMatch[1]
    combinedText = hyphenMatch[2] === '-' && shouldKeepTrailingHyphen(stem)
      ? `${stem}-${trimmedRight}`
      : `${stem}${trimmedRight}`
  } else if (CJK_CHAR_RE.test(trimmedLeft[trimmedLeft.length - 1] ?? '') && CJK_CHAR_RE.test(trimmedRight[0] ?? '')) {
    combinedText = `${trimmedLeft}${trimmedRight}`
  } else {
    combinedText = `${trimmedLeft} ${trimmedRight}`
  }

  const fragments = [...leftFragments, ...rightFragments]
  const rects = fragments.map(f => f.rect)
  const displayRects = fragments.map(f => f.displayRect)
  const bounds = unionRects(rects)
  const displayBounds = unionRects(displayRects)

  return {
    id: makeSentenceId(pageNumber, 1, combinedText, bounds),
    pageNumber,
    order: 1,
    blockId: leftBlock.id,
    blockKind: 'paragraph',
    columnIndex: leftBlock.columnIndex,
    text: combinedText,
    rects,
    displayRects,
    bounds,
    displayBounds,
    fragments,
    crossColumn: rightBlock.columnIndex !== leftBlock.columnIndex
  }
}

const COMMON_SHORT_ENGLISH_WORDS = new Set([
  'in', 'of', 'to', 'on', 'at', 'by', 'as', 'is', 'be', 'or', 'an', 'we', 'it', 'if', 'do', 'no', 'so', 'up', 'us',
  'for', 'the', 'and', 'not', 'are', 'was', 'can', 'may', 'its', 'our', 'all', 'one', 'two', 'new', 'use', 'see',
  'set', 'sum', 'row', 'now', 'has', 'had', 'but', 'any', 'few', 'via', 'per', 'etc', 'fig', 'sec', 'eq', 'end',
  'let', 'out', 'top', 'add', 'sub', 'max', 'min'
])

interface RawInlineFormulaMatch {
  startInLine: number
  endInLine: number
  fallbackText: string
  displayRect: PageRect
  baselineY: number
  lineFontSize: number
}

function isScriptSpanItem(item: ProjectedTextItem, line: LineSegment): boolean {
  return item.em <= line.em * 0.85 && Math.abs(item.baseline - line.logicalBaseline) >= line.em * 0.14
}

const SI_MICRO_UNIT_RE = /^[μ\u00B5](?:s|ms|m|g|l|L|w|W|a|A|v|V|f|F|N|Hz|mol|Ω)\b/
const MICRO_UNIT_SUFFIX_RE = /^(?:s|ms|m|g|l|L|w|W|a|A|v|V|f|F|N|Hz|mol|Ω)(?:[^A-Za-z]|$)/
const SINGLE_GREEK_OR_UNICODE_MATH_RE = /^[\u0391-\u03A9\u03B1-\u03C9\u2100-\u214F\u2200-\u22FF\u2A00-\u2AFF]$/

function isUnitMicroSpan(spans: readonly LineSpan[], index: number, lineEm: number): boolean {
  const curItem = spans[index]?.item
  if (!curItem) return false
  const cur = curItem.str.trim()
  if (!/^[μ\u00B5]/.test(cur)) return false
  if (SI_MICRO_UNIT_RE.test(cur)) return true
  if (cur === 'μ' || cur === '\u00B5') {
    const nextItem = spans[index + 1]?.item
    if (nextItem) {
      const gap = nextItem.logicalRect.x - (curItem.logicalRect.x + curItem.logicalRect.width)
      if (gap <= lineEm * 0.55 && MICRO_UNIT_SUFFIX_RE.test(nextItem.str.trim())) {
        return true
      }
    }
  }
  return false
}

function isCompactInlineMathSpan(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 36) return false
  if (/^(?:O|Ω|Θ|o|ω)\([^()]{1,24}\)$/.test(trimmed)) return true
  if (/^[A-Za-z]\([A-Za-z0-9,+\-−*/\s′]{1,16}\)$/.test(trimmed) && !/^[a-z]\(s\)$/i.test(trimmed)) return true
  if (/^[A-Za-z\u0391-\u03A9\u03B1-\u03C9]+_[A-Za-z0-9,+\-−]+$/.test(trimmed)) return true
  if (
    /^[A-Za-z0-9\u0391-\u03A9\u03B1-\u03C9′_()[\]]{1,8}\s*(?:[=<>≤≥≠≈∈∉±×÷·⊕⊗\u2212])\s*[A-Za-z0-9\u0391-\u03A9\u03B1-\u03C9′_()[\].+\-*/]{1,10}$/.test(
      trimmed
    )
  ) {
    return true
  }
  return false
}

function isMathTokenItem(
  item: ProjectedTextItem,
  line: LineSegment,
  bodyFontName: string,
  spans: readonly LineSpan[],
  spanIndex: number
): boolean {
  const trimmed = item.str.trim()
  if (!trimmed) return false
  if (isUnitMicroSpan(spans, spanIndex, line.em)) return false

  const prose = countProseWords(trimmed)
  if (isScriptSpanItem(item, line)) {
    return prose.total <= 1
  }
  if (prose.total >= 2 || prose.long >= 1) {
    return false
  }

  if (isCompactInlineMathSpan(trimmed)) return true

  if (
    MATH_OP_TEST_RE.test(trimmed) ||
    /[\u2100-\u214F\u2200-\u22FF\u2A00-\u2AFF]/.test(trimmed) ||
    /@[A-Z]\b/.test(trimmed) ||
    /[′″]/.test(trimmed)
  ) {
    return true
  }
  if (bodyFontName && item.fontName && item.fontName !== bodyFontName && prose.long === 0) {
    if (/^[()[\]{}|,=+−\-*/<>:;.'′]+$/.test(trimmed)) return true
    if (
      trimmed.length <= 4 &&
      !COMMON_SHORT_ENGLISH_WORDS.has(trimmed.toLowerCase()) &&
      !/^[A-Z][a-z]{2,}$/.test(trimmed)
    ) {
      return true
    }
  }
  return false
}

function isSandwichedFormulaConnector(
  item: ProjectedTextItem,
  prevItem: ProjectedTextItem,
  nextItem: ProjectedTextItem,
  line: LineSegment
): boolean {
  const trimmed = item.str.trim()
  if (!trimmed || trimmed.length > 4) return false
  if (trimmed === ',') {
    const prevComplex =
      isScriptSpanItem(prevItem, line) ||
      MATH_OP_TEST_RE.test(prevItem.str) ||
      /[()[\]{}]/.test(prevItem.str)
    const nextComplex =
      isScriptSpanItem(nextItem, line) ||
      MATH_OP_TEST_RE.test(nextItem.str) ||
      /[()[\]{}]/.test(nextItem.str)
    return prevComplex || nextComplex
  }
  if (/^(?:min|max|sup|inf|log|ln|exp|det|dim)$/i.test(trimmed)) {
    return /[(\u2200-\u22FF]/.test(prevItem.str) || nextItem.str.trim().startsWith('(')
  }
  return /^[0-9()[\]{}|,+\-−*/:.,'′\s]+$/.test(trimmed)
}

function extractLineInlineFormulas(line: LineSegment, bodyFontName: string): RawInlineFormulaMatch[] {
  if (line.spans.length === 0) return []
  const marked = line.spans.map((span, idx) => isMathTokenItem(span.item, line, bodyFontName, line.spans, idx))

  for (let i = 1; i < line.spans.length - 1; i += 1) {
    if (marked[i] || !marked[i - 1] || !marked[i + 1]) continue
    if (!isSandwichedFormulaConnector(line.spans[i].item, line.spans[i - 1].item, line.spans[i + 1].item, line)) {
      continue
    }
    const prevR = line.spans[i - 1].item.logicalRect
    const curR = line.spans[i].item.logicalRect
    const nextR = line.spans[i + 1].item.logicalRect
    const maxGap = Math.max(line.em * 0.85, 7)
    if (curR.x - (prevR.x + prevR.width) <= maxGap && nextR.x - (curR.x + curR.width) <= maxGap) {
      marked[i] = true
    }
  }

  // 紧贴合并公式边缘的数字/短斜体符号前缀后缀（如 a_{n+1} 被拆成的 an + +1，或 p < 0.05、V_R）
  for (let pass = 0; pass < 2; pass += 1) {
    let changed = false
    for (let i = 0; i < line.spans.length; i += 1) {
      if (marked[i]) continue
      const curItem = line.spans[i].item
      const trimmed = curItem.str.trim()
      if (!trimmed || isUnitMicroSpan(line.spans, i, line.em)) continue
      const curR = curItem.logicalRect
      if (i > 0 && marked[i - 1]) {
        const prevItem = line.spans[i - 1].item
        const prevR = prevItem.logicalRect
        const gap = curR.x - (prevR.x + prevR.width)
        const prevTrim = prevItem.str.trim()
        if (gap <= 1.5 && /[+\-−=*/^_({\[]$/.test(prevTrim) && /^\d+$/.test(trimmed)) {
          marked[i] = true
          changed = true
          continue
        }
        if (
          gap <= line.em * 0.75 &&
          /^[=<>≤≥≠≈∈∉]$/.test(prevTrim) &&
          /^(?:\d+(?:\.\d+)?|[A-Za-z\u0391-\u03A9\u03B1-\u03C9][A-Za-z0-9_′()[\]]{0,6})$/.test(trimmed) &&
          !COMMON_SHORT_ENGLISH_WORDS.has(trimmed.toLowerCase())
        ) {
          marked[i] = true
          changed = true
          continue
        }
      }
      if (i + 1 < line.spans.length && marked[i + 1]) {
        const nextItem = line.spans[i + 1].item
        const nextR = nextItem.logicalRect
        const gap = nextR.x - (curR.x + curR.width)
        const nextTrim = nextItem.str.trim()
        if (
          gap <= 1.5 &&
          bodyFontName &&
          curItem.fontName &&
          curItem.fontName !== bodyFontName &&
          /^[A-Za-z]{1,3}$/.test(trimmed) &&
          /^[+\-−=^_0-9]/.test(nextTrim)
        ) {
          marked[i] = true
          changed = true
          continue
        }
        if (
          gap <= 1.5 &&
          /^[A-Za-z]{1,2}$/.test(trimmed) &&
          !COMMON_SHORT_ENGLISH_WORDS.has(trimmed.toLowerCase()) &&
          isScriptSpanItem(nextItem, line)
        ) {
          marked[i] = true
          changed = true
          continue
        }
        if (
          gap <= line.em * 0.75 &&
          /^[=<>≤≥≠≈∈∉]$/.test(nextTrim) &&
          /^[A-Za-z0-9\u0391-\u03A9\u03B1-\u03C9′()[\]]{1,4}$/.test(trimmed) &&
          !COMMON_SHORT_ENGLISH_WORDS.has(trimmed.toLowerCase())
        ) {
          marked[i] = true
          changed = true
        }
      }
    }
    if (!changed) break
  }

  const runs: Array<{ startIdx: number; endIdx: number }> = []
  let idx = 0
  while (idx < line.spans.length) {
    if (!marked[idx]) {
      idx += 1
      continue
    }
    const startIdx = idx
    let endIdx = idx
    let groupRight = line.spans[idx].item.logicalRect.x + line.spans[idx].item.logicalRect.width
    while (endIdx + 1 < line.spans.length && marked[endIdx + 1]) {
      const nextRect = line.spans[endIdx + 1].item.logicalRect
      if (nextRect.x - groupRight > Math.max(line.em * 0.9, 8)) break
      endIdx += 1
      groupRight = Math.max(groupRight, nextRect.x + nextRect.width)
    }
    runs.push({ startIdx, endIdx })
    idx = endIdx + 1
  }

  const results: RawInlineFormulaMatch[] = []
  for (const run of runs) {
    let sIdx = run.startIdx
    let eIdx = run.endIdx
    while (sIdx < eIdx) {
      const t = line.spans[sIdx].item.str.trim()
      if (/^[.,;:]+$/.test(t) && (!bodyFontName || line.spans[sIdx].item.fontName === bodyFontName)) {
        sIdx += 1
      } else {
        break
      }
    }
    while (eIdx > sIdx) {
      const t = line.spans[eIdx].item.str.trim()
      if (/^[.,;:]+$/.test(t) && (!bodyFontName || line.spans[eIdx].item.fontName === bodyFontName)) {
        eIdx -= 1
      } else {
        break
      }
    }

    const groupSpans = line.spans.slice(sIdx, eIdx + 1)
    if (groupSpans.length === 0) continue

    const startInLine = groupSpans[0].startInLine
    const endInLine = groupSpans[groupSpans.length - 1].endInLine
    const fallbackText = line.text.slice(startInLine, endInLine).trim()
    if (!fallbackText) continue

    if (SI_MICRO_UNIT_RE.test(fallbackText)) continue
    if (/^\[\d+(?:\s*[-–—,]\s*\d+)*\]$/.test(fallbackText)) continue
    if (/^\((?:\d+|[ivx]+|[a-z])\)$/i.test(fallbackText)) continue
    if (/^[.,;:]+$/.test(fallbackText)) continue

    if (
      groupSpans.every(
        sp =>
          (isScriptSpanItem(sp.item, line) && /^(?:\d{1,2}[a-z]?|[*†‡§])$/.test(sp.item.str.trim())) ||
          /^[·.,;:\s]+$/.test(sp.item.str)
      )
    ) {
      continue
    }

    if (
      groupSpans.length === 1 &&
      /^[A-Za-z0-9]$/.test(fallbackText) &&
      !isScriptSpanItem(groupSpans[0].item, line)
    ) {
      continue
    }

    const hasScript = groupSpans.some(sp => isScriptSpanItem(sp.item, line))
    const hasSingleGreekOrUnicodeOp =
      fallbackText.length === 1 && SINGLE_GREEK_OR_UNICODE_MATH_RE.test(fallbackText)
    const hasMathSym =
      hasSingleGreekOrUnicodeOp ||
      ((MATH_OP_TEST_RE.test(fallbackText) ||
        /[\u2100-\u214F\u2200-\u22FF\u2A00-\u2AFF′″]/.test(fallbackText)) &&
        fallbackText.length >= 2)
    const hasMathFontConstruct =
      (groupSpans.length >= 2 &&
        groupSpans.some(sp => Boolean(bodyFontName && sp.item.fontName && sp.item.fontName !== bodyFontName)) &&
        fallbackText.length >= 2) ||
      groupSpans.some(sp => /^[A-Za-z]\d+$/.test(sp.item.str.trim()))
    const hasCompactMath = isCompactInlineMathSpan(fallbackText)

    if (!hasScript && !hasMathSym && !hasMathFontConstruct && !hasCompactMath) continue

    const displayRect = unionRects(groupSpans.map(sp => sp.item.displayRect))
    results.push({
      startInLine,
      endInLine,
      fallbackText,
      displayRect,
      baselineY: line.logicalBaseline,
      lineFontSize: line.em
    })
  }

  return results
}

function buildInlineFormulaLinesText(
  lines: readonly LineSegment[],
  bodyFontName: string
): { translationSourceText: string; inlineFormulas: InlineFormulaSpan[] } | null {
  const inlineFormulas: InlineFormulaSpan[] = []
  let text = ''
  let suppressNextJoinSpace = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const matches = extractLineInlineFormulas(line, bodyFontName)
    const prevLine = i > 0 ? lines[i - 1] : undefined
    const nextLine = i + 1 < lines.length ? lines[i + 1] : undefined
    let lineRaw = line.text
    if (matches.length > 0) {
      let replaced = ''
      let cursor = 0
      for (const m of matches) {
        replaced += lineRaw.slice(cursor, m.startInLine)
        const token = `⟪M${inlineFormulas.length + 1}⟫`
        let top = m.displayRect.y
        let bottom = m.displayRect.y + m.displayRect.height
        const mRight = m.displayRect.x + m.displayRect.width

        if (prevLine) {
          const overlapsPrev = prevLine.spans.some(
            sp =>
              sp.item.displayRect.x + sp.item.displayRect.width > m.displayRect.x &&
              sp.item.displayRect.x < mRight
          )
          if (overlapsPrev) {
            const safeTop = prevLine.logicalBaseline + Math.max(1.8, prevLine.em * 0.22)
            if (safeTop > top && bottom - safeTop >= line.em * 0.65) {
              top = safeTop
            }
          }
        }
        if (nextLine) {
          const overlapsNext = nextLine.spans.some(
            sp =>
              sp.item.displayRect.x + sp.item.displayRect.width > m.displayRect.x &&
              sp.item.displayRect.x < mRight
          )
          if (overlapsNext) {
            const safeBottom = nextLine.logicalBaseline - Math.max(6.8, nextLine.em * 0.72)
            if (safeBottom < bottom && safeBottom - top >= line.em * 0.65) {
              bottom = safeBottom
            }
          }
        }

        inlineFormulas.push({
          token,
          fallbackText: m.fallbackText,
          displayRect: {
            x: m.displayRect.x,
            y: top,
            width: m.displayRect.width,
            height: Math.max(1, bottom - top)
          },
          baselineY: m.baselineY,
          lineFontSize: m.lineFontSize
        })
        replaced += token
        cursor = m.endInLine
      }
      replaced += lineRaw.slice(cursor)
      lineRaw = replaced
    }

    let lineText = lineRaw.trim()
    if (i > 0 && text.length > 0 && !suppressNextJoinSpace) {
      const prevChar = text[text.length - 1]
      const nextChar = lineText[0] ?? ''
      if (!(CJK_CHAR_RE.test(prevChar) && CJK_CHAR_RE.test(nextChar))) {
        text += ' '
      }
    }
    suppressNextJoinSpace = false

    if (i < lines.length - 1) {
      const nextText = lines[i + 1].text.trim()
      const hyphenMatch = lineText.match(/^(.*[A-Za-z])([-\u00AD\u2010])$/)
      if (hyphenMatch && /^[a-z]/.test(nextText)) {
        const stem = hyphenMatch[1]
        if (hyphenMatch[2] === '-' && shouldKeepTrailingHyphen(stem)) {
          lineText = `${stem}-`
        } else {
          lineText = stem
        }
        suppressNextJoinSpace = true
      }
    }

    text += lineText
  }

  if (inlineFormulas.length === 0) return null
  return { translationSourceText: text.trim(), inlineFormulas }
}

function buildBlocksAndSentences(
  bands: readonly LayoutBand[],
  pageNumber: number,
  bodyFontSize: number,
  bodyFontName: string,
  dominantOrientation: ReadingOrientation,
  geometry: PageGeometry | null,
  logicalHints: PageGraphicHints | null
): { blocks: AnalyzedBlock[]; sentences: AnalyzedSentence[] } {
  const allBlocks: AnalyzedBlock[] = []

  const materializeDraftBlock = (draft: DraftBlock, blockIndex: number): AnalyzedBlock => {
    const blockId = `p${pageNumber}-b${String(blockIndex + 1).padStart(3, '0')}`
    const lineRects = draft.lines.flatMap(l => (l.trailingEquationTag ? [l.pdfRect, l.trailingEquationTag.pdfRect] : [l.pdfRect]))
    const lineDisplayRects = draft.lines.flatMap(l =>
      l.trailingEquationTag ? [l.displayRect, l.trailingEquationTag.displayRect] : [l.displayRect]
    )
    const bounds = unionRects(lineRects)
    const displayBounds = unionRects(lineDisplayRects)
    const { text, contributions } = assembleLinesText(draft.lines)

    const rawSlices: RawSentenceSlice[] =
      draft.kind === 'heading' || draft.kind === 'formula' || draft.kind === 'table' || draft.kind === 'figure'
        ? [{ text: text.trim(), startOffset: text.indexOf(text.trim()), endOffset: text.indexOf(text.trim()) + text.trim().length }]
        : splitAcademicSentences(text)

    const sentences: AnalyzedSentence[] = []
    for (const slice of rawSlices) {
      if (!slice.text.trim()) continue
      let cleanText = slice.text
      if (draft.kind === 'formula' && draft.lines.some(l => l.trailingEquationTag)) {
        const tag = draft.lines.find(l => l.trailingEquationTag)?.trailingEquationTag?.text.trim()
        if (tag && !cleanText.endsWith(tag)) {
          cleanText = `${cleanText} ${tag}`
        }
      }
      const fragments = projectSliceRects(contributions, slice.startOffset, slice.endOffset, geometry, pageNumber)
      const rects = fragments.map(f => f.rect)
      const displayRects = fragments.map(f => f.displayRect)
      const sBounds = rects.length > 0 ? unionRects(rects) : bounds
      const sDisplayBounds = displayRects.length > 0 ? unionRects(displayRects) : displayBounds

      sentences.push({
        id: '',
        pageNumber,
        order: 0,
        blockId,
        blockKind: draft.kind,
        columnIndex: draft.columnIndex,
        text: cleanText,
        rects: rects.length > 0 ? rects : [bounds],
        displayRects: displayRects.length > 0 ? displayRects : [displayBounds],
        bounds: sBounds,
        displayBounds: sDisplayBounds,
        fragments,
        crossColumn: false
      })
    }

    const inlineFormulaMeta =
      draft.kind !== 'formula' &&
      draft.kind !== 'table' &&
      draft.kind !== 'figure' &&
      dominantOrientation === 0 &&
      draft.lines.length > 0
        ? buildInlineFormulaLinesText(draft.lines, bodyFontName)
        : null

    return {
      id: blockId,
      pageNumber,
      order: blockIndex + 1,
      kind: draft.kind,
      columnIndex: draft.columnIndex,
      fontSize: draft.fontSize,
      isBold: draft.isBold,
      bounds,
      displayBounds,
      sentences,
      ...(inlineFormulaMeta
        ? {
            inlineFormulas: inlineFormulaMeta.inlineFormulas,
            translationSourceText: inlineFormulaMeta.translationSourceText
          }
        : {})
    }
  }

  for (const band of bands) {
    if (band.kind === 'spanning') {
      const spanLines = band.linesByColumn.get(0) ?? []
      for (const draft of groupLinesIntoBlocks(spanLines, 0, bodyFontSize, bodyFontName, logicalHints)) {
        allBlocks.push(materializeDraftBlock(draft, allBlocks.length))
      }
      continue
    }

    const colIndices = [...band.linesByColumn.keys()].sort((a, b) => a - b)
    const bandColumns: Array<{ colIndex: number; drafts: DraftBlock[]; blocks: AnalyzedBlock[] }> = []

    for (const colIndex of colIndices) {
      const colLines = band.linesByColumn.get(colIndex) ?? []
      const drafts = groupLinesIntoBlocks(colLines, colIndex, bodyFontSize, bodyFontName, logicalHints)
      const materialized = drafts.map(d => {
        const block = materializeDraftBlock(d, allBlocks.length)
        allBlocks.push(block)
        return block
      })
      bandColumns.push({ colIndex, drafts, blocks: materialized })
    }

    // 处理同一 Band 内前栏最后一块向下一栏第一块的跨栏续句
    for (let c = 0; c < bandColumns.length - 1; c += 1) {
      const leftCol = bandColumns[c]
      const rightCol = bandColumns[c + 1]
      if (leftCol.blocks.length === 0 || rightCol.blocks.length === 0) continue
      const leftDraft = leftCol.drafts[leftCol.drafts.length - 1]
      const rightDraft = rightCol.drafts[0]
      const leftBlock = leftCol.blocks[leftCol.blocks.length - 1]
      const rightBlock = rightCol.blocks[0]
      if (leftBlock.sentences.length === 0 || rightBlock.sentences.length === 0) continue

      const leftText = leftBlock.sentences.map(s => s.text).join(' ')
      const rightText = rightBlock.sentences.map(s => s.text).join(' ')
      if (!canMergeCrossColumnBlocks(leftDraft, rightDraft, leftText, rightText, bodyFontSize)) continue

      const leftTail = leftBlock.sentences.pop()!
      const rightHead = rightBlock.sentences.shift()!
      const merged = mergeSentenceFromTwoBlocks(
        leftBlock,
        rightBlock,
        leftTail.text,
        rightHead.text,
        leftTail.fragments,
        rightHead.fragments,
        pageNumber
      )
      leftBlock.sentences.push(merged)
      leftBlock.continuesToNextColumn = true
      leftBlock.continuedSentenceId = merged.id
      if (dominantOrientation === 0 && rightBlock.sentences.length === 0) {
        const rebuiltInline = buildInlineFormulaLinesText([...leftDraft.lines, ...rightDraft.lines], bodyFontName)
        leftBlock.inlineFormulas = rebuiltInline?.inlineFormulas
        leftBlock.translationSourceText = rebuiltInline?.translationSourceText
      } else {
        leftBlock.inlineFormulas = undefined
        leftBlock.translationSourceText = undefined
      }
      rightBlock.inlineFormulas = undefined
      rightBlock.translationSourceText = undefined
      rightBlock.continuedFromPrevColumn = true
      rightBlock.continuedSentenceId = merged.id
    }
  }

  return resequencePageBlocks(allBlocks, pageNumber)
}

function resequencePageBlocks(blocks: AnalyzedBlock[], pageNumber: number): { blocks: AnalyzedBlock[]; sentences: AnalyzedSentence[] } {
  const sentences: AnalyzedSentence[] = []
  const cleanedBlocks: AnalyzedBlock[] = []
  const sentenceIdRemap = new Map<string, string>()
  let sentenceOrder = 0
  let blockOrder = 0

  for (const block of blocks) {
    if (block.sentences.length === 0 && !block.continuedFromPrevColumn) continue
    blockOrder += 1
    const blockId = `p${pageNumber}-b${String(blockOrder).padStart(3, '0')}`
    const updatedSentences: AnalyzedSentence[] = []
    for (const s of block.sentences) {
      sentenceOrder += 1
      const id = makeSentenceId(pageNumber, sentenceOrder, s.text, s.bounds)
      if (s.id) sentenceIdRemap.set(s.id, id)
      const nextSentence: AnalyzedSentence = {
        ...s,
        id,
        order: sentenceOrder,
        blockId
      }
      updatedSentences.push(nextSentence)
      sentences.push(nextSentence)
    }
    cleanedBlocks.push({
      ...block,
      id: blockId,
      order: blockOrder,
      sentences: updatedSentences
    })
  }

  for (const block of cleanedBlocks) {
    if (block.continuedSentenceId) {
      block.continuedSentenceId = sentenceIdRemap.get(block.continuedSentenceId) ?? block.continuedSentenceId
    }
  }

  return { blocks: cleanedBlocks, sentences }
}

export function analyzePageLayout(
  textContent: PageTextContent,
  geometry: PageGeometry,
  options?: AnalyzePageLayoutOptions
): PageLayoutResult {
  const { items, dominantOrientation, natWidth, natHeight, logicalHeight, logicalWidth } = projectTextItems(
    textContent,
    geometry
  )

  if (items.length === 0) {
    return {
      pageNumber: geometry.pageNumber,
      naturalWidth: natWidth,
      naturalHeight: natHeight,
      columnCount: 0,
      bodyFontSize: 11,
      hasText: false,
      blocks: [],
      sentences: [],
      filteredItems: []
    }
  }

  const filteredItems: FilteredLayoutItem[] = []
  const readingItems: ProjectedTextItem[] = []
  for (const item of items) {
    if (isMarginStamp(item, dominantOrientation, logicalWidth)) {
      filteredItems.push({
        text: item.str.trim(),
        reason: 'margin-stamp',
        displayRect: item.displayRect,
        pdfRect: item.pdfRect
      })
    } else {
      readingItems.push(item)
    }
  }

  if (readingItems.length === 0) {
    return {
      pageNumber: geometry.pageNumber,
      naturalWidth: natWidth,
      naturalHeight: natHeight,
      columnCount: 0,
      bodyFontSize: 11,
      hasText: true,
      blocks: [],
      sentences: [],
      filteredItems
    }
  }

  const logicalHints = toLogicalGraphicHints(options?.graphicHints, natWidth, natHeight, dominantOrientation)
  const clusteredLines = clusterIntoLineSegments(readingItems)
  const bodyFontSize = weightedMedian(
    clusteredLines.map(line => ({ value: line.em, weight: Math.max(1, line.text.trim().length) }))
  )

  const fontWeights = new Map<string, number>()
  for (const item of readingItems) {
    if (!item.fontName) continue
    if (item.em < bodyFontSize * 0.9 || item.em > bodyFontSize * 1.15) continue
    const trimmedLen = item.str.replace(/\s+/g, '').length
    if (trimmedLen === 0) continue
    fontWeights.set(item.fontName, (fontWeights.get(item.fontName) ?? 0) + trimmedLen)
  }
  let bodyFontName = ''
  let maxFontWeight = -1
  for (const [name, weight] of fontWeights.entries()) {
    if (weight > maxFontWeight) {
      maxFontWeight = weight
      bodyFontName = name
    }
  }

  const fractionBars = logicalHints?.fractionBars ?? []
  const rawLines = splitEquationTagIfNotFormula(clusteredLines, bodyFontSize, bodyFontName, fractionBars)

  const edgeFilter = filterSinglePageEdgeItems(rawLines, logicalHeight, bodyFontSize)
  filteredItems.push(...edgeFilter.filtered)

  const gutters = detectColumnGutters(edgeFilter.bodyLines, bodyFontSize, logicalHints)
  const gutterSplitLines =
    gutters.length > 0
      ? splitEquationTagIfNotFormula(splitLinesAtColumnGutters(edgeFilter.bodyLines, gutters), bodyFontSize, bodyFontName, fractionBars)
      : edgeFilter.bodyLines
  const splitXs = gutters.map(g => g.splitX)
  markSpanningTablesAndFigures(gutterSplitLines, splitXs, logicalHints, bodyFontSize)
  const { bands, columnCount } = buildReadingBands(gutterSplitLines, splitXs, bodyFontSize)

  const { blocks, sentences } = buildBlocksAndSentences(
    bands,
    geometry.pageNumber,
    bodyFontSize,
    bodyFontName,
    dominantOrientation,
    geometry,
    logicalHints
  )

  return {
    pageNumber: geometry.pageNumber,
    naturalWidth: natWidth,
    naturalHeight: natHeight,
    columnCount,
    bodyFontSize,
    hasText: true,
    blocks,
    sentences,
    filteredItems
  }
}

function normalizeRepeatText(text: string): string {
  return text.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * 跨页重复页眉/页脚二次精炼：当已分析页数 >= 2 时，将在多页同纵坐标带重复出现的孤立短边缘块迁入 filteredItems。
 * 无变化页保持原对象引用不变，避免多余 UI 重渲染。
 */
export function refineDocumentHeadersFooters(pages: Map<number, PageLayoutResult>): Map<number, PageLayoutResult> {
  if (pages.size < 2) return pages

  interface EdgeCandidate {
    pageNumber: number
    blockId: string
    reason: 'header' | 'footer'
    maskedText: string
    quantizedBand: number
  }

  const occurrences = new Map<string, EdgeCandidate[]>()

  for (const [pageNumber, page] of pages) {
    if (!page.hasText || page.naturalHeight <= 0 || page.blocks.length < 2) continue
    const topCutoff = page.naturalHeight * 0.22
    const bottomCutoff = page.naturalHeight * 0.78

    for (const block of page.blocks) {
      const text = block.sentences.map(s => s.text).join(' ').trim()
      if (!text || text.length > 90 || block.sentences.length > 1) continue
      if (CAPTION_RE.test(text) || NUMBERED_HEADING_RE.test(text) || STANDARD_HEADING_RE.test(text)) continue
      if (block.fontSize > page.bodyFontSize * 1.08) continue

      const cy = block.displayBounds.y + block.displayBounds.height / 2
      let reason: 'header' | 'footer' | null = null
      if (cy <= topCutoff) reason = 'header'
      else if (cy >= bottomCutoff) reason = 'footer'
      if (!reason) continue

      const maskedText = normalizeRepeatText(text)
      if (!maskedText || maskedText === '#') continue
      const quantizedBand = Math.round(cy / 12) * 12
      const key = `${reason}:${maskedText}@${quantizedBand}`
      const list = occurrences.get(key)
      const entry: EdgeCandidate = { pageNumber, blockId: block.id, reason, maskedText, quantizedBand }
      if (list) list.push(entry)
      else occurrences.set(key, [entry])
    }
  }

  const removalsByPage = new Map<number, Map<string, 'header' | 'footer'>>()
  for (const entries of occurrences.values()) {
    const distinctPages = new Set(entries.map(e => e.pageNumber))
    if (distinctPages.size < 2) continue
    for (const entry of entries) {
      let map = removalsByPage.get(entry.pageNumber)
      if (!map) {
        map = new Map()
        removalsByPage.set(entry.pageNumber, map)
      }
      map.set(entry.blockId, entry.reason)
    }
  }

  if (removalsByPage.size === 0) return pages

  const refined = new Map(pages)
  for (const [pageNumber, removeMap] of removalsByPage) {
    const existing = pages.get(pageNumber)
    if (!existing) continue
    const extraFiltered: FilteredLayoutItem[] = []
    const keptBlocks: AnalyzedBlock[] = []

    for (const block of existing.blocks) {
      const reason = removeMap.get(block.id)
      if (reason) {
        extraFiltered.push({
          text: block.sentences.map(s => s.text).join(' ').trim(),
          reason,
          displayRect: block.displayBounds,
          pdfRect: block.bounds
        })
      } else {
        keptBlocks.push(block)
      }
    }

    if (extraFiltered.length === 0) continue
    const resequenced = resequencePageBlocks(keptBlocks, pageNumber)
    refined.set(pageNumber, {
      ...existing,
      blocks: resequenced.blocks,
      sentences: resequenced.sentences,
      filteredItems: [...existing.filteredItems, ...extraFiltered]
    })
  }

  return refined
}

/** 供测试与高亮层核对：将任意未缩放 PDF 坐标矩形列表通过 PageGeometry 投影为当前 Viewport CSS 像素矩形。 */
export function projectPdfRectsToViewport(geometry: PageGeometry, rects: readonly PageRect[]): PageRect[] {
  return rects.map(rect => pdfRectToViewport(geometry, rect))
}

/** 计算译文源文本的确定性双重 FNV-1a 64-bit 十六进制签名（16 位小写十六进制）。 */
export function hashTranslationBlockSource(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  const rev = [...normalized].reverse().join('')
  return `${fnv1a32Hex(normalized)}${fnv1a32Hex(rev)}`
}

/**
 * 为可翻译语义块生成稳定键（绑定页面、语义类型、量化 PDF 坐标与源文本哈希）。
 * 即使后续跨页精炼移除页眉/页脚导致顺序号微调，已译其它块的缓存键仍保持完全一致。
 */
export function computeStableTranslationBlockKey(block: AnalyzedBlock): string {
  const sourceText = block.sentences.map(s => s.text).join(' ').trim()
  const qx = Math.round(block.bounds.x)
  const qy = Math.round(block.bounds.y)
  const sig = fnv1a32Hex(`${qx},${qy}:${sourceText}`)
  return `p${block.pageNumber}-${block.kind}-${sig}`
}

/**
 * 在渲染就绪的 PDF Canvas 瞬时采样每个待译块四角边缘像素中位底色。
 * 白纸默认归化为 `#ffffff`；彩底/浅灰框自动保留原块底色以便原页底图无痕覆写。
 */
export function sampleBlockBackgroundColors(
  canvas: HTMLCanvasElement,
  layout: PageLayoutResult,
  geometry: PageGeometry
): Record<string, string> {
  const colors: Record<string, string> = {}
  const ctx = canvas.getContext('2d')
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return colors

  const scaleX = geometry.outputScale.x
  const scaleY = geometry.outputScale.y

  for (const block of layout.blocks) {
    if (block.kind === 'formula' || block.kind === 'table' || block.kind === 'figure') continue
    const key = computeStableTranslationBlockKey(block)
    const viewRect = pdfRectToViewport(geometry, block.bounds)
    const pxLeft = Math.max(0, Math.min(canvas.width - 1, Math.floor(viewRect.x * scaleX) - 1))
    const pxTop = Math.max(0, Math.min(canvas.height - 1, Math.floor(viewRect.y * scaleY) - 1))
    const pxRight = Math.max(pxLeft, Math.min(canvas.width - 1, Math.ceil((viewRect.x + viewRect.width) * scaleX) + 1))
    const pxBottom = Math.max(pxTop, Math.min(canvas.height - 1, Math.ceil((viewRect.y + viewRect.height) * scaleY) + 1))

    const sampleCoords: Array<[number, number]> = [
      [pxLeft, pxTop],
      [pxRight, pxTop],
      [pxLeft, pxBottom],
      [pxRight, pxBottom],
      [Math.floor((pxLeft + pxRight) / 2), pxTop],
      [Math.floor((pxLeft + pxRight) / 2), pxBottom]
    ]

    const bgSamples: Array<[number, number, number]> = []
    for (const [sx, sy] of sampleCoords) {
      try {
        const data = ctx.getImageData(sx, sy, 1, 1).data
        if (data[3] < 200) continue
        // 过滤偶发压在黑字笔画或边框细线上的暗像素
        if (data[0] < 120 && data[1] < 120 && data[2] < 120) continue
        bgSamples.push([data[0], data[1], data[2]])
      } catch {
        // 忽略越界读写错误
      }
    }

    if (bgSamples.length === 0) {
      colors[key] = '#ffffff'
      continue
    }

    const rs = bgSamples.map(s => s[0]).sort((a, b) => a - b)
    const gs = bgSamples.map(s => s[1]).sort((a, b) => a - b)
    const bs = bgSamples.map(s => s[2]).sort((a, b) => a - b)
    const mid = Math.floor(bgSamples.length / 2)
    const r = rs[mid]
    const g = gs[mid]
    const b = bs[mid]
    colors[key] = r >= 244 && g >= 244 && b >= 244 ? '#ffffff' : `rgb(${r}, ${g}, ${b})`
  }

  return colors
}
