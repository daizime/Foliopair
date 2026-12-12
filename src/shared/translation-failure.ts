import type { TranslatePageResult } from './contracts'

type PageFailureCode = 'INVALID_CONTENT' | 'CANCELLED'

export class TranslationPageError extends Error {
  constructor(readonly code: PageFailureCode, message: string) {
    super(message)
  }
}

// 通过 IPC 与 contextBridge 传递普通数据，避免跨上下文抛出 Error 时丢失 code。
export type TranslationPageResponse =
  | { ok: true; result: TranslatePageResult }
  | { ok: false; code: PageFailureCode; message: string }

export function unwrapTranslation(response: TranslationPageResponse): TranslatePageResult {
  if (!response.ok) throw new TranslationPageError(response.code, response.message)
  return response.result
}
