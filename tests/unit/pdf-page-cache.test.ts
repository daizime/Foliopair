import { expect, test, vi } from 'vitest'
import { buildPageTextIndex, findMatchesInText, PdfSearchService } from '../../src/renderer/src/features/reader/pdf-search'
import { analyzePdfPage } from '../../src/renderer/src/features/reader/page-analysis'
import type { PDFDocumentProxy } from '../../src/renderer/src/features/reader/pdf-engine'

// 合成文字与 PDF 页代理，覆盖缓存、并发、失败清理。真实 PDF 渲染由 Electron 测试验证。
const options = { caseSensitive: true }
test('合成含空字符的索引命中映射回文字层原始范围', () => {
  const text = 'xx Syn\0thetic \0\n sample.'
  const [match] = findMatchesInText(text, 'Synthetic sample', 1, options)
  expect(text.slice(match.startOffset, match.endOffset)).toBe(text.slice(3, -1))
})
test('已渲染页复用 UTF-16 索引，跨行命中保留原始偏移，空白页也不重复提取', async () => {
  const getPage = vi.fn()
  const search = new PdfSearchService({ numPages: 2, getPage })
  const index = buildPageTextIndex({ items: [{ str: '📕 A', hasEOL: true }, { str: 'B' }] })
  search.seedPage(1, index.text)
  search.seedPage(2, '')
  expect(await search.search('A B', options)).toMatchObject([{ pageNumber: 1, startOffset: 3, endOffset: 6 }])
  expect(getPage).not.toHaveBeenCalled()
})

test('并发查找共用一次提取，超出缓存预算的页仍可匹配，失败后可重试', async () => {
  const cleanup = vi.fn()
  const getTextContent = vi.fn(async () => ({ items: [{ str: 'synthetic' }] }))
  const getPage = vi.fn(async () => ({ getTextContent, cleanup }))
  const search = new PdfSearchService({ numPages: 1, getPage }, 3)
  const both = await Promise.all([search.search('syn', options), search.search('the', options)])
  expect(both.map(hits => hits.length)).toEqual([1, 1])
  expect(getTextContent).toHaveBeenCalledTimes(1)
  getTextContent.mockRejectedValueOnce(new Error('synthetic read failure'))
  const progress = vi.fn()
  await search.search('syn', options, { onProgress: progress })
  expect(progress).toHaveBeenCalledWith([], true, 1)
  expect(await search.search('syn', options)).toHaveLength(1)
  expect(cleanup).toHaveBeenCalledTimes(3)
})

test('文献释放后，迟到的页面不再提取文字', async () => {
  const cleanup = vi.fn(), getTextContent = vi.fn()
  const search = new PdfSearchService({ numPages: 1, getPage: async () => ({ cleanup, getTextContent }) })
  const pending = search.search('syn', options)
  search.dispose()
  expect(await pending).toEqual([])
  expect(getTextContent).not.toHaveBeenCalled()
  expect(cleanup).toHaveBeenCalledOnce()
})

test('版面分析按 PDF 实例和页码合并在途请求，失败后释放页面并允许重试', async () => {
  const cleanup = vi.fn()
  const page = {
    getViewport: () => ({ width: 400, height: 600 }),
    getTextContent: vi.fn(async () => ({ items: [], styles: {} })),
    getOperatorList: async () => null,
    cleanup
  }
  page.getTextContent.mockRejectedValueOnce(new Error('synthetic'))
  const createPdf = () => ({ numPages: 1, getPage: vi.fn(async () => page) } as unknown as PDFDocumentProxy)
  const pdf = createPdf()
  const a = analyzePdfPage(pdf, 1)
  expect(analyzePdfPage(pdf, 1)).toBe(a)
  await expect(a).rejects.toThrow('synthetic')
  const b = analyzePdfPage(pdf, 1)
  const c = analyzePdfPage(createPdf(), 1)
  expect(c).not.toBe(b)
  await Promise.all([b, c])
  expect(page.getTextContent).toHaveBeenCalledTimes(3)
  expect(cleanup).toHaveBeenCalledTimes(3)
})
test('合成库内跳转优先呈现目标页，完整搜索顺序不变，目标页只提取一次', async () => {
  const getPage = vi.fn(async (number: number) => ({
    getTextContent: async () => ({ items: [{ str: 'Sample ' + number }] })
  }))
  const search = new PdfSearchService({ numPages: 3, getPage }, 1)
  const updates: number[][] = []
  const results = await search.search('sample', { caseSensitive: false }, {
    previewPage: 3, yieldEvery: 1,
    onProgress: matches => updates.push(matches.map(item => item.pageNumber))
  })
  expect(updates).toEqual([[3], [1, 2, 3]])
  expect(results.map(item => item.pageNumber)).toEqual([1, 2, 3])
  expect(getPage.mock.calls.flat()).toEqual([3, 1, 2])
})
