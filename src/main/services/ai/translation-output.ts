import type { TranslationBlockInput } from '../../../shared/contracts'
import { matchesFormulaPlaceholders } from '../../../shared/formula-placeholders'

function extractJsonObjectOrArray(rawText: string): unknown {
  let cleaned = rawText.trim()
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenceMatch) cleaned = fenceMatch[1].trim()

  const firstObj = cleaned.indexOf('{')
  const lastObj = cleaned.lastIndexOf('}')
  if (firstObj !== -1 && lastObj > firstObj) {
    try {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1)) as unknown
    } catch {
      // 继续尝试顶层解析或数组提取
    }
  }

  const firstArr = cleaned.indexOf('[')
  const lastArr = cleaned.lastIndexOf(']')
  if (firstArr !== -1 && lastArr > firstArr) {
    try {
      return JSON.parse(cleaned.slice(firstArr, lastArr + 1)) as unknown
    } catch {
      // ignore
    }
  }

  return JSON.parse(cleaned) as unknown
}

/**
 * 规整单个译文块内部的多余换行，防止覆盖层出现额外空行，同时完整保留所有字符与符号原貌。
 */
export function normalizeTranslatedBlockText(text: string): string {
  const lf = text.replace(/\r\n?/g, '\n')
  const joinedCjk = lf.replace(
    /([\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af，。！？；：、（）《》「」『』【】])\s*\n+\s*([\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af（《「『【])/g,
    '$1$2'
  )
  return joinedCjk
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function parseBatchTranslationOutput(
  rawText: string,
  expectedBlocks: readonly TranslationBlockInput[]
): Map<string, string> {
  const result = new Map<string, string>()
  try {
    const parsed = extractJsonObjectOrArray(rawText)
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { translations?: unknown }).translations)
        ? (parsed as { translations: unknown[] }).translations
        : null

    if (items) {
      for (const entry of items) {
        if (!entry || typeof entry !== 'object') continue
        const obj = entry as { id?: unknown; blockId?: unknown; text?: unknown; translatedText?: unknown }
        const id = typeof obj.id === 'string' ? obj.id : typeof obj.blockId === 'string' ? obj.blockId : ''
        const rawValue =
          typeof obj.text === 'string'
            ? obj.text
            : typeof obj.translatedText === 'string'
              ? obj.translatedText
              : ''
        const text = normalizeTranslatedBlockText(rawValue)
        if (id && text) {
          result.set(id, text)
        }
      }
    } else if (expectedBlocks.length === 1 && parsed && typeof parsed === 'object') {
      const obj = parsed as { text?: unknown; translatedText?: unknown }
      const rawValue =
        typeof obj.text === 'string'
          ? obj.text
          : typeof obj.translatedText === 'string'
            ? obj.translatedText
            : ''
      const singleText = normalizeTranslatedBlockText(rawValue)
      if (singleText) {
        result.set(expectedBlocks[0].blockId, singleText)
      }
    }
  } catch {
    if (expectedBlocks.length === 1) {
      const stripped = normalizeTranslatedBlockText(
        rawText
          .trim()
          .replace(/^```(?:text|markdown|json)?\s*/i, '')
          .replace(/```$/i, '')
      )
      if (stripped && !stripped.startsWith('{')) {
        result.set(expectedBlocks[0].blockId, stripped)
      }
    }
  }
  return result
}

export function hasAllExpectedFormulaPlaceholders(sourceText: string, translatedText: string): boolean {
  return matchesFormulaPlaceholders(sourceText, translatedText)
}
