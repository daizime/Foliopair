import { analyzePageLayout, type PageLayoutResult } from './layout-analysis'
import type { PDFDocumentProxy } from './pdf-engine'
import type { PageGeometry } from './pdf-geometry'
import { extractPageGraphicHints, type PdfOperatorListLike } from './pdf-graphics'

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

// 只合并同一 PDF 实例、同一页正在进行的分析。完成后释放引用，不建立第二份长期版面缓存。
const pending = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageLayoutResult | null>>>()

export function analyzePdfPage(pdf: PDFDocumentProxy, pageNumber: number): Promise<PageLayoutResult | null> {
  let pages = pending.get(pdf)
  if (!pages) {
    pages = new Map()
    pending.set(pdf, pages)
  }
  const active = pages.get(pageNumber)
  if (active) return active
  const task = analyzePage(pdf, pageNumber).finally(() => pages.delete(pageNumber))
  pages.set(pageNumber, task)
  return task
}
