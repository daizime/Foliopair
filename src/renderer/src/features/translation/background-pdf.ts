import { loadPdf } from '../reader/pdf-engine'
import { analyzePdfPage } from '../reader/page-analysis'

// 后台翻译、预译及导出按需创建各自的 PDF.js 句柄，不占用阅读器当前文献。
export function createBackgroundPdf(documentId: string) {
  let opening: Promise<ReturnType<typeof loadPdf>> | undefined
  let closed = false
  return {
    async analyze(page: number) {
      if (closed) return null
      opening ??= window.paperflow.readPdfBytes(documentId).then(loadPdf)
      const pdf = await (await opening).promise
      return closed ? null : analyzePdfPage(pdf, page)
    },
    async destroy() {
      closed = true
      await opening?.then(handle => handle.destroy()).catch(() => {})
    }
  }
}
