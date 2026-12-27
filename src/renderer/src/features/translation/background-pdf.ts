import type { loadPdf } from '../reader/pdf-session'
import { analyzePdfPage } from '../reader/page-analysis'

// 后台翻译、预译及导出按需创建各自的 PDF.js 句柄，不占用阅读器当前文献。
export function createBackgroundPdf(documentId: string) {
  let opening: Promise<ReturnType<typeof loadPdf> | null> | undefined
  let closed = false
  return {
    async analyze(page: number) {
      if (closed) return null
      opening ??= Promise.all([window.paperflow.readPdfBytes(documentId), import('../reader/pdf-session')])
        .then(([bytes, engine]) => closed ? null : engine.loadPdf(bytes))
      const handle = await opening
      if (!handle) return null
      const pdf = await handle.promise
      return closed ? null : analyzePdfPage(pdf, page)
    },
    async destroy() {
      closed = true
      await opening?.then(handle => handle?.destroy()).catch(() => {})
    }
  }
}
