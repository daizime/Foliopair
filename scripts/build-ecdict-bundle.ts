import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'

interface RawRow {
  word: string
  phonetic: string | null
  translation: string | null
  collins: number | null
  oxford: number | null
  tag: string | null
  bnc: number | null
  frq: number | null
  exchange: string | null
}

export interface OfflineDictionaryBundle {
  version: 1
  source: 'ECDICT-1.0.28'
  license: 'MIT'
  entryCount: number
  inflectionCount: number
  /** 小写词条 -> 释义字符串，或 [音标, 释义字符串] */
  words: Record<string, string | [string, string]>
  /** 小写词形变化 -> 存在于 words 中的小写原形键 */
  lemmas: Record<string, string>
}

const VALID_WORD_RE = /^[a-z][a-z0-9' -]{0,44}$/
const SINGLE_WORD_RE = /^[a-z][a-z-]{1,31}$/

/** 常见学术拉丁短语、复合词与高频科研术语（从 ECDICT 原库定向补齐，即便 BNC/FRQ 未收录） */
const CURATED_ACADEMIC_HEADWORDS: readonly string[] = [
  'in situ',
  'ad hoc',
  'et al',
  'de facto',
  'a priori',
  'a posteriori',
  'in vitro',
  'in vivo',
  'per se',
  'vice versa',
  'mutatis mutandis',
  'status quo',
  'inter alia',
  'ex ante',
  'ex post',
  'ipso facto',
  'ceteris paribus',
  'bona fide',
  'prima facie',
  'trade-off',
  'tradeoff',
  'state-of-the-art',
  'real-time',
  'fine-grained',
  'coarse-grained',
  'end-to-end',
  'backpropagation',
  'overpotential',
  'equivariant',
  'autoregressive',
  'hyperparameter',
  'sublinear',
  'superlinear',
  'polylogarithmic',
  'microarchitecture',
  'disaggregated',
  'disaggregate',
  'amortized',
  'amortize',
  'idempotent',
  'matrices',
  'indices',
  'criteria',
  'eigenvalue',
  'eigenvector',
  'tokenization',
  'quantization',
  'distillation',
  'prefill',
  'offloading',
  'pipelining',
  'sharding',
  'linearizability',
  'serializability'
]

function normalizePhonetic(raw: string | null): string {
  if (!raw) return ''
  return raw
    .replace(/\u04d9/g, 'ə')
    .replace(/\^/g, 'ɡ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanTranslation(raw: string | null): string {
  if (!raw) return ''
  const rawLines = raw
    .replace(/\\n/g, '\n')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  if (rawLines.length === 0) return ''

  const nonWeb = rawLines.filter(line => !line.startsWith('[网络]'))
  const chosen = (nonWeb.length > 0 ? nonWeb : rawLines).slice(0, 6)
  const joined = chosen.join('\n').trim()
  if (joined.length <= 260) return joined
  // 在整行边界内尽量保留完整释义
  const clipped: string[] = []
  let len = 0
  for (const line of chosen) {
    if (clipped.length > 0 && len + line.length + 1 > 260) break
    clipped.push(line.length > 260 ? `${line.slice(0, 259)}…` : line)
    len += line.length + 1
  }
  return clipped.join('\n')
}

function parseExchange(raw: string | null): { lemma: string | null; inflections: string[] } {
  if (!raw) return { lemma: null, inflections: [] }
  let lemma: string | null = null
  const inflections: string[] = []
  for (const part of raw.split('/')) {
    const colon = part.indexOf(':')
    if (colon <= 0) continue
    const code = part.slice(0, colon).trim()
    const value = part.slice(colon + 1).trim().toLowerCase()
    if (!value || !SINGLE_WORD_RE.test(value)) continue
    if (code === '0') {
      lemma = value
    } else if (['p', 'd', 'i', '3', 'r', 't', 's'].includes(code)) {
      inflections.push(value)
    }
  }
  return { lemma, inflections }
}

function isPureInflectionPointer(translation: string, lemma: string): boolean {
  const compact = translation.replace(/\s+/g, '')
  if (compact.length > 64) return false
  return (
    compact.includes(`${lemma}的过去`) ||
    compact.includes(`${lemma}的复数`) ||
    compact.includes(`${lemma}的第三人称`) ||
    compact.includes(`${lemma}的现在分词`) ||
    compact.includes(`${lemma}的比较级`) ||
    compact.includes(`${lemma}的最高级`)
  )
}

function rowScore(row: RawRow): number {
  let score = 0
  if ((row.oxford ?? 0) === 1) score += 100
  if ((row.collins ?? 0) > 0) score += (row.collins ?? 0) * 15
  if (row.tag && row.tag.trim()) score += 40
  if ((row.bnc ?? 0) > 0) score += 30
  if ((row.frq ?? 0) > 0) score += 30
  if (row.phonetic && row.phonetic.trim()) score += 10
  if (row.word === row.word.toLowerCase()) score += 5
  return score
}

function parseArgs(): { dbPath: string; outPath: string } {
  const args = process.argv.slice(2)
  let dbPath = ''
  let outPath = resolve(process.cwd(), 'resources/dictionaries/ecdict-core.json.gz')
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--db' && args[i + 1]) {
      dbPath = resolve(args[i + 1])
      i += 1
    } else if (args[i] === '--out' && args[i + 1]) {
      outPath = resolve(args[i + 1])
      i += 1
    }
  }
  if (!dbPath) {
    throw new Error('用法：npx tsx scripts/build-ecdict-bundle.ts --db <stardict.db> [--out <ecdict-core.json.gz>]')
  }
  return { dbPath, outPath }
}

function main(): void {
  const { dbPath, outPath } = parseArgs()
  const db = new DatabaseSync(dbPath, { readOnly: true })

  try {
    const query = `
      SELECT word, phonetic, translation, collins, oxford, tag, bnc, frq, exchange
      FROM stardict
      WHERE translation IS NOT NULL AND trim(translation) != ''
        AND (
          (
            word NOT LIKE '% %'
            AND (
              COALESCE(oxford, 0) = 1
              OR COALESCE(collins, 0) >= 1
              OR trim(COALESCE(tag, '')) != ''
              OR (COALESCE(bnc, 0) > 0 AND COALESCE(bnc, 0) <= 60000)
              OR (COALESCE(frq, 0) > 0 AND COALESCE(frq, 0) <= 60000)
              OR translation LIKE '%[计]%'
              OR translation LIKE '%[数]%'
              OR translation LIKE '%[物]%'
              OR translation LIKE '%[化]%'
              OR translation LIKE '%[电]%'
              OR translation LIKE '%[逻]%'
            )
          )
          OR (
            word LIKE '% %'
            AND (
              COALESCE(oxford, 0) = 1
              OR COALESCE(collins, 0) >= 1
              OR trim(COALESCE(tag, '')) != ''
              OR (COALESCE(bnc, 0) > 0 AND COALESCE(bnc, 0) <= 40000)
              OR (COALESCE(frq, 0) > 0 AND COALESCE(frq, 0) <= 40000)
            )
          )
        )
    `

    const candidates = new Map<string, { row: RawRow; score: number; phonetic: string; translation: string }>()

    const considerRow = (row: RawRow): void => {
      const key = row.word.trim().toLowerCase()
      if (!key || !VALID_WORD_RE.test(key)) return
      if (!key.includes(' ') && !SINGLE_WORD_RE.test(key) && !/^[a-z][a-z'-]{1,31}$/.test(key)) return
      const translation = cleanTranslation(row.translation)
      if (!translation) return
      const phonetic = normalizePhonetic(row.phonetic)
      const score = rowScore(row)
      const existing = candidates.get(key)
      if (!existing || score > existing.score) {
        candidates.set(key, { row, score, phonetic, translation })
      }
    }

    const rows = db.prepare(query).all() as unknown as RawRow[]
    for (const row of rows) {
      considerRow(row)
    }

    // 定向补齐常见学术拉丁短语与现代学科复合词
    const exactStmt = db.prepare(
      'SELECT word, phonetic, translation, collins, oxford, tag, bnc, frq, exchange FROM stardict WHERE word = ? COLLATE NOCASE LIMIT 1'
    )
    for (const term of CURATED_ACADEMIC_HEADWORDS) {
      const row = exactStmt.get(term) as unknown as RawRow | undefined
      if (row) considerRow(row)
    }

    // 第一轮：收集所有原形映射与可合并的纯词形变化项
    const pendingLemmas = new Map<string, string>()
    const removableInflections = new Set<string>()

    for (const [key, entry] of candidates.entries()) {
      const { lemma, inflections } = parseExchange(entry.row.exchange)
      if (lemma && lemma !== key && candidates.has(lemma)) {
        pendingLemmas.set(key, lemma)
        if (isPureInflectionPointer(entry.translation, lemma)) {
          removableInflections.add(key)
        }
      }
      for (const form of inflections) {
        if (form !== key && !pendingLemmas.has(form)) {
          pendingLemmas.set(form, key)
        }
      }
    }

    for (const form of removableInflections) {
      candidates.delete(form)
    }

    const sortedWordKeys = Array.from(candidates.keys()).sort()
    const words: Record<string, string | [string, string]> = {}
    for (const key of sortedWordKeys) {
      const entry = candidates.get(key)!
      words[key] = entry.phonetic ? [entry.phonetic, entry.translation] : entry.translation
    }

    const lemmas: Record<string, string> = {}
    const sortedLemmaKeys = Array.from(pendingLemmas.keys()).sort()
    for (const form of sortedLemmaKeys) {
      const target = pendingLemmas.get(form)!
      if (form === target) continue
      if (!(target in words)) continue
      if (form in words) continue
      lemmas[form] = target
    }

    const bundle: OfflineDictionaryBundle = {
      version: 1,
      source: 'ECDICT-1.0.28',
      license: 'MIT',
      entryCount: sortedWordKeys.length,
      inflectionCount: Object.keys(lemmas).length,
      words,
      lemmas
    }

    const json = JSON.stringify(bundle)
    const compressed = gzipSync(Buffer.from(json, 'utf8'), { level: 9 })
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, compressed)

    console.log(
      `Built ${outPath}: ${bundle.entryCount} entries, ${bundle.inflectionCount} inflections, ` +
        `raw ${(json.length / (1024 * 1024)).toFixed(2)} MiB, gzip ${(compressed.length / (1024 * 1024)).toFixed(2)} MiB`
    )
  } finally {
    db.close()
  }
}

main()
