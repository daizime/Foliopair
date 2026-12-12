import { analyzePageLayout, type PageLayoutResult } from '../reader/layout-analysis'
import { loadPdf, type PDFDocumentProxy } from '../reader/pdf-engine'
import { type PageGeometry } from '../reader/pdf-geometry'
import { extractPageGraphicHints, type PdfOperatorListLike } from '../reader/pdf-graphics'

async function analyzePage(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageLayoutResult | null> {
  if (pageNumber < 1 || pageNumber > pdf.numPages) return null
  const pageObj = await pdf.getPage(pageNumber)
  try {
    const viewport = pageObj.getViewport({ scale: 1 })
    const geometry: PageGeometry = {
      pageNumber,
      viewport,
      outputScale: { x: 1, y: 1 }
    }
    const textContent = (await pageObj.getTextContent({ includeMarkedContent: true })) as Parameters<
      typeof analyzePageLayout
    >[0]
    const operatorList = await pageObj.getOperatorList().catch(() => null)
    const graphicHints = operatorList
      ? extractPageGraphicHints(operatorList as unknown as PdfOperatorListLike, geometry)
      : undefined
    return analyzePageLayout(textContent, geometry, { graphicHints })
  } finally {
    if (!pageObj.destroyed) pageObj.cleanup()
  }
}

// 后台翻译、预译及导出按需创建各自的 PDF.js 句柄，不占用阅读器当前文献。
export function createBackgroundPdf(documentId: string) {
  let handle: ReturnType<typeof loadPdf> | undefined
  return {
    async analyze(page: number) {
      handle ??= loadPdf(await window.paperflow.readPdfBytes(documentId))
      return analyzePage(await handle.promise, page)
    },
    async destroy() {
      await handle?.destroy().catch(() => {})
    }
  }
}
