import type { TranslatedBlockRecord } from '../../../../shared/contracts'
import {
  computeStableTranslationBlockKey,
  hashTranslationBlockSource,
  type InlineFormulaSpan,
  type PageLayoutResult
} from '../reader/layout-analysis'
import { isUsableTranslation } from '../translation/pane-translation-helpers'
import {
  alignBlockSentences,
  getBlockTranslationSourceText,
  splitTranslatedSentences
} from '../translation/sentence-alignment'

export type QuickTranslateClassification =
  | {
      kind: 'ignore'
      reason: 'empty' | 'formula' | 'non-translatable' | 'same-language' | 'too-short'
    }
  | {
      kind: 'word'
      text: string
      wordCount: number
    }
  | {
      kind: 'short-sentence'
      text: string
      wordCount: number
      sentenceCount: number
    }
  | {
      kind: 'long-selection'
      text: string
      wordCount: number
      sentenceCount: number
    }

export interface ClassifyQuickTranslateOptions {
  targetLanguage?: string
  isFormulaBlockOnly?: boolean
}

const URL_RE = /^https?:\/\/\S+$/i
const DOI_RE = /^10\.\d{4,9}\/\S+$/i
const CITATION_BRACKET_RE = /^[\[(]\s*\d+(?:\s*[-–,;\s]\s*\d+)*\s*[\])]$/
const FORMULA_SYMBOL_RE = /[=∑∫≤≥∀∃∈∉⊂⊆∪∩→←⇒⇔λθασμ∂∇≈≠±×÷√∞^_{}\\]/g
const LATIN_WORD_RE = /[a-zA-Z]+(?:['’-][a-zA-Z]+)*/g
const CJK_CHAR_RE = /[\u4e00-\u9fff]/g
const LETTER_OR_CJK_RE = /[a-zA-Z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g
const INTERNAL_SENTENCE_PUNCT_RE = /[.!?。！？;；:：]/

export const QUICK_TRANSLATE_MAX_CHARS = 1500
const MAX_WORD_MODE_WORDS = 4
const MAX_WORD_MODE_CHARS = 44
const MAX_AUTO_POPUP_WORDS = 45
const MAX_AUTO_POPUP_CHARS = 180
const MAX_AUTO_POPUP_SENTENCES = 2

function isChineseTarget(targetLanguage?: string): boolean {
  const clean = (targetLanguage ?? 'zh-CN').trim().toLowerCase()
  return !clean || clean.startsWith('zh') || clean.includes('中文')
}

function isEnglishTarget(targetLanguage?: string): boolean {
  const clean = (targetLanguage ?? '').trim().toLowerCase()
  return clean === 'en' || clean.startsWith('en-') || clean.includes('english') || clean.includes('英')
}

function looksLikeFormulaText(text: string): boolean {
  const formulaSymbols = text.match(FORMULA_SYMBOL_RE)?.length ?? 0
  if (formulaSymbols === 0) return false
  const compactLen = text.replace(/\s+/g, '').length
  if (compactLen <= 2) return true
  const words = text.match(LATIN_WORD_RE) ?? []
  const multiCharWords = words.filter(word => word.length >= 3)
  // 含数学运算符且几乎没有 3 字母以上的自然英文词时判定为公式片段
  if (formulaSymbols >= 2 && multiCharWords.length <= 1) return true
  if (formulaSymbols / Math.max(1, compactLen) >= 0.22 && multiCharWords.length <= 2) return true
  return false
}

/**
 * 按划选体量与内容特征自动分流：
 * - 公式、纯数字/编号、URL/DOI、或已是目标语言的文本自动静默；
 * - 单词/短词组（1–4 词且 ≤ 44 字符）走词典/词库模式并直接弹出；
 * - 1–2 句短句（≤ 45 词且 ≤ 180 字符且 ≤ 2 句）走短句模式并直接弹出；
 * - 大段长选区仅显示迷你「译」浮标，避免阅读遮挡与无效外网请求。
 */
export function classifyQuickTranslateSelection(
  rawText: string | undefined,
  options: ClassifyQuickTranslateOptions = {}
): QuickTranslateClassification {
  const cleaned = (rawText ?? '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return { kind: 'ignore', reason: 'empty' }

  if (options.isFormulaBlockOnly || looksLikeFormulaText(cleaned)) {
    return { kind: 'ignore', reason: 'formula' }
  }

  if (URL_RE.test(cleaned) || DOI_RE.test(cleaned) || CITATION_BRACKET_RE.test(cleaned)) {
    return { kind: 'ignore', reason: 'non-translatable' }
  }

  const meaningfulChars = cleaned.match(LETTER_OR_CJK_RE)?.length ?? 0
  if (meaningfulChars === 0) {
    return { kind: 'ignore', reason: 'non-translatable' }
  }

  const cjkCount = cleaned.match(CJK_CHAR_RE)?.length ?? 0
  const latinChars = cleaned.match(/[a-zA-Z]/g)?.length ?? 0

  if (cjkCount === 0 && latinChars < 2) {
    return { kind: 'ignore', reason: 'too-short' }
  }

  // 已处于目标语言（例如在中文译文栏划选中文）时自动静默
  if (isChineseTarget(options.targetLanguage)) {
    if (cjkCount >= 2 && latinChars / Math.max(1, cjkCount + latinChars) <= 0.2) {
      return { kind: 'ignore', reason: 'same-language' }
    }
    if (cjkCount === 1 && latinChars === 0) {
      return { kind: 'ignore', reason: 'same-language' }
    }
  } else if (isEnglishTarget(options.targetLanguage)) {
    if (latinChars >= 2 && cjkCount === 0) {
      return { kind: 'ignore', reason: 'same-language' }
    }
  }

  const clipped = cleaned.slice(0, QUICK_TRANSLATE_MAX_CHARS)
  const latinWords = clipped.match(LATIN_WORD_RE) ?? []
  const wordCount = latinWords.length
  const sentenceCount = Math.max(1, splitTranslatedSentences(clipped).length)

  // 单词或短词组（容忍末尾单个标点如 "throughput." 或 "et al."）
  const bodyWithoutEdgePunct = clipped.replace(/^["'“”‘’(\[]+|["'“”‘’)\].,;:!?]+$/g, '').trim()
  const hasInternalSentencePunct = INTERNAL_SENTENCE_PUNCT_RE.test(bodyWithoutEdgePunct)
  if (
    cjkCount === 0 &&
    wordCount >= 1 &&
    wordCount <= MAX_WORD_MODE_WORDS &&
    clipped.length <= MAX_WORD_MODE_CHARS &&
    sentenceCount <= 1 &&
    !hasInternalSentencePunct
  ) {
    return {
      kind: 'word',
      text: bodyWithoutEdgePunct || clipped,
      wordCount
    }
  }

  // 中短句（1–2 句，英文 ≤ 45 词且总长 ≤ 180 字符）：直接弹出紧凑译文卡片
  if (
    clipped.length <= MAX_AUTO_POPUP_CHARS &&
    wordCount <= MAX_AUTO_POPUP_WORDS &&
    sentenceCount <= MAX_AUTO_POPUP_SENTENCES
  ) {
    return {
      kind: 'short-sentence',
      text: clipped,
      wordCount,
      sentenceCount
    }
  }

  // 大段长选区：先仅展示迷你「译」浮标，点击再展开
  return {
    kind: 'long-selection',
    text: clipped,
    wordCount,
    sentenceCount
  }
}

export interface AlignedPageTranslationInfo {
  /** 与当前选区所在原文句对齐的本页已缓存译文句（用于词典语境反查与整句零成本复用） */
  alignedTranslatedSentence?: string
  /** 若选区已覆盖对齐原文句的 ≥ 70%，可直接作为本页译文复用，无需调用任何外部翻译 */
  reusablePageTranslation?: string
  coverageRatio: number
}

function normalizeForCoverage(raw: string): string {
  return raw
    .replace(/⟪M\d+⟫/g, '')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, '')
    .toLowerCase()
}

function restoreInlineFormulas(
  translatedText: string,
  inlineFormulas?: readonly InlineFormulaSpan[]
): string {
  if (!inlineFormulas || inlineFormulas.length === 0) {
    return translatedText.replace(/\s*⟪M\d+⟫\s*/g, ' ').replace(/\s+/g, ' ').trim()
  }
  const byToken = new Map<string, string>()
  for (const item of inlineFormulas) {
    byToken.set(item.token, item.fallbackText)
  }
  return translatedText
    .replace(/⟪M\d+⟫/g, token => byToken.get(token) ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 复用当前页已有的 `translation_cache` 与句级双向对齐结果：
 * 1. 为查词提供当前句的中文译文，供离线词典反查「本句译作：XX」；
 * 2. 当用户划选整句或连续 1–2 句且覆盖度 ≥ 70% 时，直接返回本页高质量译文（0 Token、0 外网）。
 */
export function resolveAlignedPageTranslation(params: {
  selectedText: string
  sentenceIds: readonly string[]
  blockKeys: readonly string[]
  layout: PageLayoutResult | undefined
  pageTranslations: ReadonlyMap<string, TranslatedBlockRecord> | undefined
  mode: 'word' | 'short-sentence' | 'long-selection'
}): AlignedPageTranslationInfo {
  const { selectedText, sentenceIds, blockKeys, layout, pageTranslations, mode } = params
  if (!layout || !pageTranslations || pageTranslations.size === 0 || sentenceIds.length === 0 || blockKeys.length === 0) {
    return { coverageRatio: 0 }
  }

  const targetSentenceSet = new Set(sentenceIds)
  const pendingBlocks = new Set(blockKeys)
  const coveredSentences = new Set<string>()
  const translatedParts: string[] = []
  const sourceParts: string[] = []

  for (const block of layout.blocks) {
    const key = computeStableTranslationBlockKey(block)
    if (!pendingBlocks.has(key)) continue
    const record = pageTranslations.get(key)
    const blockSource = getBlockTranslationSourceText(block)
    if (!blockSource) continue
    const sourceHash = hashTranslationBlockSource(blockSource)
    if (!isUsableTranslation(record, sourceHash, blockSource)) continue

    const alignment = alignBlockSentences(block.sentences, record.translatedText)
    const matchedSegIndices = new Set<number>()
    for (const sentence of block.sentences) {
      if (!targetSentenceSet.has(sentence.id)) continue
      const segments = alignment.sourceToTarget.get(sentence.id)
      if (!segments?.length) continue
      coveredSentences.add(sentence.id)
      sourceParts.push(sentence.text)
      for (const segIdx of segments) {
        matchedSegIndices.add(segIdx)
      }
    }
    if (matchedSegIndices.size === 0) continue

    const orderedSegments = Array.from(matchedSegIndices)
      .sort((a, b) => a - b)
      .map(idx => alignment.segments[idx]?.text ?? '')
      .filter(Boolean)
      .join('')
    const restored = restoreInlineFormulas(orderedSegments, block.inlineFormulas)
    if (restored) {
      pendingBlocks.delete(key)
      translatedParts.push(restored)
    }
  }

  // 短限定句可能只占几字。缺少任一选中段落或句子的有效对齐时，回退到完整选区查询。
  if (pendingBlocks.size > 0 || coveredSentences.size !== targetSentenceSet.size) {
    return { coverageRatio: 0 }
  }

  const alignedTranslatedSentence = translatedParts.join(' ').replace(/\s+/g, ' ').trim()
  const normSelected = normalizeForCoverage(selectedText)
  const normSource = normalizeForCoverage(sourceParts.join(' '))
  const coverageRatio = normSource.length > 0 ? normSelected.length / normSource.length : 0

  const reusablePageTranslation =
    mode !== 'word' && coverageRatio >= 0.7 && normSource.includes(normSelected)
      ? alignedTranslatedSentence
      : undefined

  return {
    alignedTranslatedSentence,
    ...(reusablePageTranslation ? { reusablePageTranslation } : {}),
    coverageRatio
  }
}
