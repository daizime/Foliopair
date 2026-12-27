import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { QuickTranslateContextMatch, QuickTranslateDefinitionGroup } from '../../shared/contracts'

export interface OfflineDictionaryBundle {
  version: 1
  source: string
  license: string
  entryCount: number
  inflectionCount: number
  words: Record<string, string | [string, string]>
  lemmas: Record<string, string>
}

export interface OfflineDictionaryHit {
  matchedKey: string
  lemma?: string
  phonetic?: string
  rawTranslation: string
  definitions: QuickTranslateDefinitionGroup[]
  conciseText: string
}

// 随包 ECDICT 1.0.28 的实测统计。仅当压缩文件完全匹配时跳过解压，更新词库后自动回退到实际解析。
const BUNDLED_SHA256 = 'bf19d3b7049720cafba16a7483c1f2231f4c0e7949c68a69eda5d28860577464'
const BUNDLED_STATS = { entryCount: 80030, inflectionCount: 52282 }

const DOMAIN_TAG_RE = /^\[(计|数|物|化|医|生|电|机|经|法|逻|统|工|信|音|军|建|农|心|哲|语|史|地|体|艺|天|矿|冶|航|水|林|纺|印|食|商|体|美|英|古|俚|口|文)\]/
const POS_PREFIX_RE = /^((?:[a-z]{1,4}\.(?:\s*&\s*[a-z]{1,4}\.)?)|(?:\[[^\]]{1,8}\]))\s*(.*)$/i
const CJK_CHAR_RE = /[\u4e00-\u9fff]/g

function resolveDefaultDictionaryPath(): string {
  const candidates = [
    resolve(__dirname, '../../resources/dictionaries/ecdict-core.json.gz'),
    resolve(__dirname, '../../../resources/dictionaries/ecdict-core.json.gz'),
    resolve(process.cwd(), 'resources/dictionaries/ecdict-core.json.gz')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0]
}

export function normalizeDictionaryQuery(raw: string): string {
  return raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function parseEcdictDefinitions(rawTranslation: string): QuickTranslateDefinitionGroup[] {
  const lines = rawTranslation
    .replace(/\\n/g, '\n')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

  const groups: QuickTranslateDefinitionGroup[] = []
  for (const line of lines) {
    const match = POS_PREFIX_RE.exec(line)
    if (match && match[2].trim()) {
      groups.push({ pos: match[1].trim(), meaning: match[2].trim() })
    } else {
      groups.push({ pos: '', meaning: line })
    }
  }
  return groups
}

export function formatConciseDictionaryTranslation(definitions: readonly QuickTranslateDefinitionGroup[]): string {
  const items = definitions
    .slice(0, 3)
    .map(group => (group.pos ? `${group.pos} ${group.meaning}` : group.meaning))
    .filter(Boolean)
  return items.join('；')
}

function countCjkChars(text: string): number {
  const matches = text.match(CJK_CHAR_RE)
  return matches ? matches.length : 0
}

function cleanCandidateGloss(raw: string): string {
  return raw
    .replace(/\([^)]*\)/g, '')
    .replace(/（[^）]*）/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/^[使把将对向被由从以]+(?:…|\.{2,3})/, '')
    .replace(/[….,，;；:：!?！？"'“”‘’\s]+/g, '')
    .trim()
}

/**
 * 结合当前页已对齐的中文译文句，从词典候选释义（或术语译法）中反查最贴合当前语境的译法。
 * 仅接受至少 2 个汉字的完整义项或去「的/地/了」词干精确命中，避免单字误报。
 */
export function matchDefinitionsInTranslatedSentence(
  definitions: readonly QuickTranslateDefinitionGroup[],
  translatedSentence: string | undefined
): QuickTranslateContextMatch | undefined {
  const sentence = translatedSentence?.replace(/\s+/g, ' ').trim()
  if (!sentence || countCjkChars(sentence) < 2) return undefined

  interface Candidate {
    term: string
    exact: boolean
    isDomain: boolean
    order: number
  }

  const candidates: Candidate[] = []
  const seen = new Set<string>()
  let order = 0

  for (const group of definitions) {
    const isDomain = DOMAIN_TAG_RE.test(group.pos)
    const parts = group.meaning.split(/[,，;；、/]/)
    for (const part of parts) {
      const cleaned = cleanCandidateGloss(part)
      if (!cleaned) continue

      const variants: Array<{ term: string; exact: boolean }> = [{ term: cleaned, exact: true }]
      if (cleaned.length >= 3 && /[的地了]$/.test(cleaned)) {
        variants.push({ term: cleaned.slice(0, -1), exact: false })
      }
      if (cleaned.length >= 4 && cleaned.startsWith('使') && !cleaned.startsWith('使用')) {
        variants.push({ term: cleaned.slice(1), exact: false })
      }

      for (const variant of variants) {
        if (countCjkChars(variant.term) < 2) continue
        if (variant.term.length > 16) continue
        const dedupKey = `${variant.term}|${variant.exact ? '1' : '0'}`
        if (seen.has(dedupKey)) continue
        seen.add(dedupKey)
        candidates.push({
          term: variant.term,
          exact: variant.exact,
          isDomain,
          order: order++
        })
      }
    }
  }

  let best: { match: QuickTranslateContextMatch; score: number; order: number } | null = null
  for (const cand of candidates) {
    const idx = sentence.indexOf(cand.term)
    if (idx === -1) continue
    const score =
      (cand.exact ? 24 : 14) +
      (cand.isDomain ? 6 : 0) +
      Math.min(cand.term.length, 8) * 4
    if (!best || score > best.score || (score === best.score && cand.order < best.order)) {
      best = {
        match: {
          term: cand.term,
          sentence,
          matchStart: idx,
          matchEnd: idx + cand.term.length
        },
        score,
        order: cand.order
      }
    }
  }

  return best?.match
}

function generateAlgorithmicLemmas(word: string): string[] {
  if (word.includes(' ') || word.length < 3) return []
  const results: string[] = []
  const add = (candidate: string): void => {
    if (candidate.length >= 2 && candidate !== word && !results.includes(candidate)) {
      results.push(candidate)
    }
  }

  // 英美拼写互转
  if (word.endsWith('isation')) add(`${word.slice(0, -7)}ization`)
  if (word.endsWith('ization')) add(`${word.slice(0, -7)}isation`)
  if (word.endsWith('ise') && word.length > 4) add(`${word.slice(0, -3)}ize`)
  if (word.endsWith('ised') && word.length > 5) add(`${word.slice(0, -4)}ize`)
  if (word.endsWith('ising') && word.length > 6) add(`${word.slice(0, -5)}ize`)
  if (word.endsWith('our') && word.length > 4) add(`${word.slice(0, -3)}or`)
  if (word.endsWith('ours') && word.length > 5) add(`${word.slice(0, -4)}or`)

  // 常见学术拉丁/希腊复数
  if (word.endsWith('ices') && word.length > 5) {
    add(`${word.slice(0, -4)}ix`)
    add(`${word.slice(0, -4)}ex`)
  }
  if (word.endsWith('ses') && word.length > 4) add(`${word.slice(0, -3)}sis`)
  if (word.endsWith('ae') && word.length > 3) add(`${word.slice(0, -1)}`)
  if (word.endsWith('ia') && word.length > 4) {
    add(`${word.slice(0, -1)}on`)
    add(`${word.slice(0, -1)}um`)
  }

  // 规则词形变化
  if (word.endsWith('ies') && word.length > 4) add(`${word.slice(0, -3)}y`)
  if (word.endsWith('ves') && word.length > 4) {
    add(`${word.slice(0, -3)}f`)
    add(`${word.slice(0, -3)}fe`)
  }
  if (word.endsWith('es') && word.length > 3) add(word.slice(0, -2))
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) add(word.slice(0, -1))

  if (word.endsWith('ied') && word.length > 4) add(`${word.slice(0, -3)}y`)
  if (word.endsWith('ed') && word.length > 4) {
    const stem = word.slice(0, -2)
    add(stem)
    add(`${stem}e`)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1))
    }
  }

  if (word.endsWith('ing') && word.length > 5) {
    const stem = word.slice(0, -3)
    add(stem)
    add(`${stem}e`)
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1))
    }
  }

  if (word.endsWith('ier') && word.length > 4) add(`${word.slice(0, -3)}y`)
  if (word.endsWith('iest') && word.length > 5) add(`${word.slice(0, -4)}y`)
  if (word.endsWith('er') && word.length > 4) {
    add(word.slice(0, -2))
    add(word.slice(0, -1))
  }
  if (word.endsWith('est') && word.length > 5) {
    add(word.slice(0, -3))
    add(word.slice(0, -2))
  }
  if (word.endsWith('ily') && word.length > 4) add(`${word.slice(0, -3)}y`)
  if (word.endsWith('ly') && word.length > 4) add(word.slice(0, -2))

  return results
}

export class OfflineDictionary {
  private readonly filePath: string
  private bundle: OfflineDictionaryBundle | null = null
  private loadAttempted = false
  private verifiedBundledStats = false

  constructor(filePath?: string) {
    this.filePath = filePath ?? resolveDefaultDictionaryPath()
  }

  private ensureLoaded(bytes?: Buffer): OfflineDictionaryBundle | null {
    if (this.bundle) return this.bundle
    if (this.loadAttempted) return null
    this.loadAttempted = true
    try {
      const compressed = bytes ?? readFileSync(this.filePath)
      const json = gunzipSync(compressed).toString('utf8')
      const parsed = JSON.parse(json) as Partial<OfflineDictionaryBundle>
      if (!parsed || typeof parsed !== 'object' || !parsed.words || !parsed.lemmas) {
        return null
      }
      const words = Object.assign(Object.create(null) as Record<string, string | [string, string]>, parsed.words)
      const lemmas = Object.assign(Object.create(null) as Record<string, string>, parsed.lemmas)
      this.bundle = {
        version: 1,
        source: typeof parsed.source === 'string' ? parsed.source : 'ECDICT',
        license: typeof parsed.license === 'string' ? parsed.license : 'MIT',
        entryCount: typeof parsed.entryCount === 'number' ? parsed.entryCount : Object.keys(words).length,
        inflectionCount:
          typeof parsed.inflectionCount === 'number' ? parsed.inflectionCount : Object.keys(lemmas).length,
        words,
        lemmas
      }
      return this.bundle
    } catch {
      return null
    }
  }

  getStats(): { entryCount: number; inflectionCount: number } {
    if (!this.loadAttempted) {
      if (this.verifiedBundledStats) return { ...BUNDLED_STATS }
      try {
        const bytes = readFileSync(this.filePath)
        if (createHash('sha256').update(bytes).digest('hex') === BUNDLED_SHA256) {
          this.verifiedBundledStats = true
          return { ...BUNDLED_STATS }
        }
        this.ensureLoaded(bytes)
      } catch {
        this.loadAttempted = true
      }
    }
    return {
      entryCount: this.bundle?.entryCount ?? 0,
      inflectionCount: this.bundle?.inflectionCount ?? 0
    }
  }

  private readEntry(bundle: OfflineDictionaryBundle, key: string, lemma?: string): OfflineDictionaryHit | null {
    if (!Object.hasOwn(bundle.words, key)) return null
    const raw = bundle.words[key]
    if (!raw || (typeof raw !== 'string' && !Array.isArray(raw))) return null
    const [phonetic, translation] = Array.isArray(raw) ? raw : ['', raw]
    if (typeof translation !== 'string') return null
    const definitions = parseEcdictDefinitions(translation)
    if (definitions.length === 0) return null
    return {
      matchedKey: key,
      ...(lemma ? { lemma } : {}),
      ...(phonetic ? { phonetic } : {}),
      rawTranslation: translation,
      definitions,
      conciseText: formatConciseDictionaryTranslation(definitions)
    }
  }

  private lookupLemmaKey(bundle: OfflineDictionaryBundle, key: string): string | null {
    if (!Object.hasOwn(bundle.lemmas, key)) return null
    const value = bundle.lemmas[key]
    return typeof value === 'string' && value.length > 0 ? value : null
  }

  lookup(rawQuery: string): OfflineDictionaryHit | null {
    const normalized = normalizeDictionaryQuery(rawQuery)
    if (!normalized) return null
    const bundle = this.ensureLoaded()
    if (!bundle) return null

    // 1. 精确命中
    const direct = this.readEntry(bundle, normalized)
    if (direct) return direct

    // 2. 连字符与空格等价变体（如 trade off <-> trade-off，PDF 断词 dis-aggregated -> disaggregated）
    if (normalized.includes(' ')) {
      const hyphenated = normalized.replace(/\s+/g, '-')
      const hyphenHit = this.readEntry(bundle, hyphenated)
      if (hyphenHit) return hyphenHit
    } else if (normalized.includes('-')) {
      const spaced = normalized.replace(/-/g, ' ')
      const spacedHit = this.readEntry(bundle, spaced)
      if (spacedHit) return spacedHit
      const joined = normalized.replace(/-/g, '')
      const joinedHit = this.readEntry(bundle, joined)
      if (joinedHit) return joinedHit
      const joinedLemma = this.lookupLemmaKey(bundle, joined)
      if (joinedLemma) {
        const hit = this.readEntry(bundle, joinedLemma, joinedLemma)
        if (hit) return hit
      }
    }

    // 3. ECDICT 预构建词形变化表命中（含不规则变形）
    const mappedLemma = this.lookupLemmaKey(bundle, normalized)
    if (mappedLemma) {
      const lemmaHit = this.readEntry(bundle, mappedLemma, mappedLemma)
      if (lemmaHit) return lemmaHit
    }

    // 4. 轻量规则词形还原兜底
    for (const candidate of generateAlgorithmicLemmas(normalized)) {
      const hit = this.readEntry(bundle, candidate, candidate)
      if (hit) return hit
      const chained = this.lookupLemmaKey(bundle, candidate)
      if (chained) {
        const chainedHit = this.readEntry(bundle, chained, chained)
        if (chainedHit) return chainedHit
      }
    }

    return null
  }
}

let sharedOfflineDictionary: OfflineDictionary | null = null

export function getSharedOfflineDictionary(): OfflineDictionary {
  if (!sharedOfflineDictionary) {
    sharedOfflineDictionary = new OfflineDictionary()
  }
  return sharedOfflineDictionary
}
