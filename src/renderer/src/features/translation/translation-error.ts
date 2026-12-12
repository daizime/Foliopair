import type { TranslatePageInput } from '../../../../shared/contracts'
import { TranslationPageError, unwrapTranslation } from '../../../../shared/translation-failure'

export async function requestPageTranslation(input: TranslatePageInput) {
  return unwrapTranslation(await window.paperflow.translatePage(input, 'outcome'))
}

export function isCancelledTranslation(error: unknown): boolean {
  return error instanceof TranslationPageError && error.code === 'CANCELLED'
}

/** 剥离 Electron IPC invoke 固定前缀，保留真实可读的翻译错误信息。 */
export function formatTranslationErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').trim()
  return cleaned || '翻译请求失败，请检查翻译引擎配置。'
}
