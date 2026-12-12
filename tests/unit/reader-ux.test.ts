import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { DocumentRecord } from '../../src/shared/contracts'
import {
  CLOSED_ALL_SENTINEL,
  recentDocumentIds,
  resolveSelectedLibraryDocument
} from '../../src/renderer/src/features/library/useLibrary'
import { ZERO_CROP_INSETS, measureCanvasCropInsets } from '../../src/renderer/src/features/reader/margin-crop'
import { extractPdfOutline, type OutlineDocumentLike } from '../../src/renderer/src/features/reader/pdf-outline'
import {
  PdfSearchService,
  buildPageTextIndex,
  findMatchesInText,
  findTextRangesForMatch,
  type SearchDocumentLike
} from '../../src/renderer/src/features/reader/pdf-search'
import {
  EMPTY_STAGE_ENCOURAGEMENTS,
  pickEmptyStageEncouragement
} from '../../src/renderer/src/features/workspace/empty-stage'

function createCanvasPixels(width: number, height: number, fill = [255, 255, 255, 255]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0]
    data[i + 1] = fill[1]
    data[i + 2] = fill[2]
    data[i + 3] = fill[3]
  }
  return data
}

function paintRect(
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  x: number,
  y: number,
  width: number,
  height: number,
  rgba: [number, number, number, number]
): void {
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) {
      const idx = (row * canvasWidth + col) * 4
      pixels[idx] = rgba[0]
      pixels[idx + 1] = rgba[1]
      pixels[idx + 2] = rgba[2]
      pixels[idx + 3] = rgba[3]
    }
  }
}

describe('margin-crop measureCanvasCropInsets', () => {
  test('returns zero insets for blank white pages and near-white/transparent noise', () => {
    const blank = createCanvasPixels(100, 120)
    expect(measureCanvasCropInsets(blank, 100, 120, 8)).toEqual(ZERO_CROP_INSETS)

    // Near-white (min channel >= 240) and low alpha (< 64) should still count as blank
    paintRect(blank, 100, 20, 20, 40, 40, [240, 240, 240, 255])
    paintRect(blank, 100, 40, 40, 20, 20, [0, 0, 0, 63])
    expect(measureCanvasCropInsets(blank, 100, 120, 8)).toEqual(ZERO_CROP_INSETS)

    expect(measureCanvasCropInsets(new Uint8ClampedArray(10), 10, 10, 8)).toEqual(ZERO_CROP_INSETS)
  })

  test('computes normalized insets with padding for centered ink box', () => {
    const pixels = createCanvasPixels(200, 200)
    // Ink spans x=[40..159], y=[50..149] (even coordinates hit by stride 2)
    paintRect(pixels, 200, 40, 50, 120, 100, [10, 10, 10, 255])
    const insets = measureCanvasCropInsets(pixels, 200, 200, 10)
    // minX=40, maxX=158 -> contentLeft=30, contentRight=169 -> left=30/200=0.15, right=31/200=0.155
    expect(insets.left).toBeCloseTo(0.15, 3)
    expect(insets.right).toBeCloseTo(0.155, 3)
    // minY=50, maxY=148 -> contentTop=40, contentBottom=159 -> top=0.2, bottom=0.205
    expect(insets.top).toBeCloseTo(0.2, 3)
    expect(insets.bottom).toBeCloseTo(0.205, 3)
  })

  test('clamps each side to <= 0.35 and combined axis crop to <= 0.65', () => {
    const pixels = createCanvasPixels(200, 200)
    // Tiny centered ink at (100, 100)
    paintRect(pixels, 200, 100, 100, 2, 2, [0, 0, 0, 255])
    const insets = measureCanvasCropInsets(pixels, 200, 200, 4)
    expect(insets.left).toBeLessThanOrEqual(0.35)
    expect(insets.right).toBeLessThanOrEqual(0.35)
    expect(insets.top).toBeLessThanOrEqual(0.35)
    expect(insets.bottom).toBeLessThanOrEqual(0.35)
    expect(insets.left + insets.right).toBeCloseTo(0.65, 6)
    expect(insets.top + insets.bottom).toBeCloseTo(0.65, 6)
  })
})

describe('pdf-search pure helpers and cancelable service', () => {
  test('buildPageTextIndex preserves divIndex parity with TextLayer and separates EOL', () => {
    const index = buildPageTextIndex({
      items: [
        { type: 'beginMarkedContent', id: 'mc1' },
        { str: 'Title', hasEOL: false },
        { str: '', hasEOL: true },
        { str: 'QUANTUM_', hasEOL: false },
        { str: 'BENCHMARK', hasEOL: true },
        { type: 'endMarkedContent' },
        { str: 'Next line', hasEOL: false }
      ]
    })

    expect(index.text).toBe('Title\nQUANTUM_BENCHMARK\nNext line')
    expect(index.spans).toEqual([
      { divIndex: 0, startOffset: 0, endOffset: 5 },
      // divIndex 1 was str === '' with hasEOL: true -> inserted '\n' at offset 5
      { divIndex: 2, startOffset: 6, endOffset: 14 },
      { divIndex: 3, startOffset: 14, endOffset: 23 },
      // hasEOL at offset 23 -> '\n'
      { divIndex: 4, startOffset: 24, endOffset: 33 }
    ])

    const matches = findMatchesInText(index.text, 'quantum_benchmark', 1, { caseSensitive: false })
    expect(matches).toHaveLength(1)
    expect(matches[0]).toEqual({
      id: '1:0:6:23',
      pageNumber: 1,
      matchIndexOnPage: 0,
      startOffset: 6,
      endOffset: 23
    })

    expect(findTextRangesForMatch(index.spans, matches[0].startOffset, matches[0].endOffset)).toEqual([
      { divIndex: 2, localStart: 0, localEnd: 8 },
      { divIndex: 3, localStart: 0, localEnd: 9 }
    ])
  })

  test('findMatchesInText handles case sensitivity and Unicode expansion offsets', () => {
    expect(findMatchesInText('abc', '', 1, { caseSensitive: false })).toEqual([])
    const text = 'İ alpha BETA beta'
    const insensitive = findMatchesInText(text, 'beta', 2, { caseSensitive: false })
    expect(insensitive.map(m => text.slice(m.startOffset, m.endOffset))).toEqual(['BETA', 'beta'])
    expect(insensitive.map(m => m.matchIndexOnPage)).toEqual([0, 1])

    const sensitive = findMatchesInText(text, 'beta', 2, { caseSensitive: true })
    expect(sensitive.map(m => text.slice(m.startOffset, m.endOffset))).toEqual(['beta'])
  })

  test('合成跨行短语折叠空白后精确映射到两处文字，Unicode 扩展不产生空区间', () => {
    const index = buildPageTextIndex({ items: [{ str: 'İ Study ', hasEOL: true }, { str: '\t Model' }] })
    const [match] = findMatchesInText(index.text, 'study model', 2, { caseSensitive: false })
    expect(index.text.slice(match.startOffset, match.endOffset)).toBe('Study \n\t Model')
    expect(findTextRangesForMatch(index.spans, match.startOffset, match.endOffset)).toEqual([
      { divIndex: 0, localStart: 2, localEnd: 8 },
      { divIndex: 1, localStart: 0, localEnd: 7 }
    ])
    expect(findMatchesInText('İ', 'i', 1, { caseSensitive: false })[0]).toMatchObject({ startOffset: 0, endOffset: 1 })
    expect(findMatchesInText(index.text, 'Study  Model', 2, { caseSensitive: true })).toHaveLength(1)
    expect(findMatchesInText(index.text, '  ', 2, { caseSensitive: false })).toEqual([])
  })

  test('单页提取失败时继续查找并报告，下一轮仍可重新读取失败页', async () => {
    let fail = true
    const service = new PdfSearchService({ numPages: 3, getPage: async page => ({
      getTextContent: async () => {
        if (fail && page === 2) throw new Error('合成页面错误')
        return { items: [{ str: 'test' }] }
      }
    }) })
    const onProgress = vi.fn()
    const result = await service.search('test', { caseSensitive: false }, { onProgress })
    expect(result.map(hit => hit.pageNumber)).toEqual([1, 3])
    expect(onProgress).toHaveBeenLastCalledWith(result, true, 1)
    fail = false
    await expect(service.search('test', { caseSensitive: false })).resolves.toHaveLength(3)
  })

  test('PdfSearchService caches pages lazily, yields across batches, and cancels via AbortSignal', async () => {
    const getTextContent = vi.fn(async (pageNumber: number) => ({
      items: [{ str: `Page ${pageNumber} QUANTUM_BENCHMARK`, hasEOL: false }]
    }))
    const doc: SearchDocumentLike = {
      numPages: 45,
      getPage: vi.fn(async (pageNumber: number) => ({
        getTextContent: () => getTextContent(pageNumber)
      }))
    }

    const service = new PdfSearchService(doc)
    const progressBatches: number[] = []
    const matches = await service.search('QUANTUM_BENCHMARK', { caseSensitive: true }, {
      yieldEvery: 20,
      onProgress: (partial, done) => {
        if (!done) progressBatches.push(partial.length)
      }
    })

    expect(matches).toHaveLength(45)
    expect(progressBatches).toEqual([20, 40])
    expect(getTextContent).toHaveBeenCalledTimes(45)

    // Second query reuses cached page text without invoking getPage again
    const second = await service.search('Page 45', { caseSensitive: true })
    expect(second).toHaveLength(1)
    expect(second[0].pageNumber).toBe(45)
    expect(getTextContent).toHaveBeenCalledTimes(45)

    // Abort mid-scan on a fresh uncached service
    const abortController = new AbortController()
    let calls = 0
    const slowDoc: SearchDocumentLike = {
      numPages: 50,
      getPage: async pageNumber => ({
        getTextContent: async () => {
          calls++
          if (pageNumber === 5) abortController.abort()
          return { items: [{ str: `Hit ${pageNumber}`, hasEOL: false }] }
        }
      })
    }
    const slowService = new PdfSearchService(slowDoc)
    const abortedResult = await slowService.search('Hit', { caseSensitive: false }, { signal: abortController.signal })
    expect(abortedResult).toEqual([])
    expect(calls).toBeLessThanOrEqual(5)
  })
})

describe('pdf-outline extraction and reader-ux fixture audit', () => {
  test('extractPdfOutline ignores external URLs and resolves internal destinations', async () => {
    const mockPdf: OutlineDocumentLike = {
      numPages: 5,
      getOutline: async () => [
        { title: 'External Link', dest: null, url: 'https://example.invalid/evil', items: [] },
        {
          title: 'Chapter 1',
          dest: 'named-ch1',
          url: null,
          items: [
            { title: '', dest: [{ num: 10, gen: 0 }, { name: 'Fit' }], url: null, items: [] }
          ]
        },
        {
          title: 'Grouping Header',
          dest: null,
          url: null,
          items: [{ title: 'Nested Valid', dest: [4, { name: 'Fit' }], url: null, items: [] }]
        }
      ],
      getDestination: async id => (id === 'named-ch1' ? [{ num: 2, gen: 0 }] : null),
      getPageIndex: async ref => (ref.num === 2 ? 0 : ref.num === 10 ? 2 : -1)
    }

    const outline = await extractPdfOutline(mockPdf)
    expect(outline).toEqual([
      {
        id: 'outline-1',
        title: 'Chapter 1',
        pageNumber: 1,
        items: [{ id: 'outline-1-0', title: '未命名书签', pageNumber: 3, items: [] }]
      },
      {
        id: 'outline-2',
        title: 'Grouping Header',
        pageNumber: null,
        items: [{ id: 'outline-2-0', title: 'Nested Valid', pageNumber: 5, items: [] }]
      }
    ])
  })

  test('real reader-ux-fixture.pdf extracts outlines and search counts via PDF.js', async () => {
    const pdfBytes = new Uint8Array(
      await readFile(resolve('tests/fixtures/verification/reader-ux/reader-ux-fixture.pdf'))
    )
    const task = getDocument({
      data: pdfBytes,
      standardFontDataUrl: resolve('node_modules/pdfjs-dist/standard_fonts').replaceAll('\\', '/') + '/',
      useSystemFonts: false
    })
    try {
      const pdf = await task.promise
      const outlines = await extractPdfOutline(pdf)
      expect(outlines).toHaveLength(3)
      expect(outlines[1].title).toBe('2. Cropped Layout Methods')
      expect(outlines[1].pageNumber).toBe(2)
      expect(outlines[1].items[0].title).toBe('2.1 Nested Bookmark Target')
      expect(outlines[1].items[0].pageNumber).toBe(2)

      const service = new PdfSearchService(pdf)
      const insensitive = await service.search('QUANTUM_BENCHMARK', { caseSensitive: false })
      const sensitive = await service.search('QUANTUM_BENCHMARK', { caseSensitive: true })
      expect(insensitive).toHaveLength(6)
      expect(sensitive).toHaveLength(3)
      expect(sensitive.map(m => m.pageNumber)).toEqual([1, 2, 3])
    } finally {
      await task.destroy()
    }
  })
})

describe('空工作台鼓励语与关闭全部 PDF 状态解析', () => {
  const makeDoc = (id: string, isTemporary = false): DocumentRecord => ({
    id,
    originalFilename: `${id}.pdf`,
    displayTitle: id,
    byteSize: 1024,
    pageCount: 3,
    importedAt: '2026-12-03T00:00:00.000Z',
    starred: false,
    tags: [],
    folderId: null,
    readingStatus: 'unread',
    ...(isTemporary ? { isTemporary: true } : {})
  })

  test('最近阅读按聚焦顺序去重，过滤已删除及临时文献并保留旧进度', () => {
    expect(recentDocumentIds(['b', 'removed', 'b', 'temp'], [makeDoc('a'), makeDoc('b'), makeDoc('temp', true)],
      { a: 4, temp: 3, b: 1 })).toEqual(['b', 'a'])
  })

  test('resolveSelectedLibraryDocument 尊重 __none__ 关闭哨兵并兼容初始空值与失效 ID 回退', () => {
    const perm1 = makeDoc('perm-1')
    const perm2 = makeDoc('perm-2')
    const temp1 = makeDoc('temp-1', true)

    // 关闭全部 PDF 后即使库中仍有文献也不应强制弹回第一篇
    expect(resolveSelectedLibraryDocument(CLOSED_ALL_SENTINEL, [perm1, perm2], [temp1])).toBeNull()
    // 未设置或首次打开且库非空时保持回退到首篇正式文献
    expect(resolveSelectedLibraryDocument(null, [perm1, perm2], [temp1])?.id).toBe('perm-1')
    expect(resolveSelectedLibraryDocument(null, [], [temp1])).toBeNull()
    // 明确选中文献（正式或临时）时精准命中
    expect(resolveSelectedLibraryDocument('perm-2', [perm1, perm2], [temp1])?.id).toBe('perm-2')
    expect(resolveSelectedLibraryDocument('temp-1', [perm1], [temp1])?.id).toBe('temp-1')
    // 失效 ID 安全回退到首篇正式文献
    expect(resolveSelectedLibraryDocument('deleted-doc', [perm1], [temp1])?.id).toBe('perm-1')
  })

  test('pickEmptyStageEncouragement 安全循环索引且每条鼓励语均有完整主副文案', () => {
    expect(EMPTY_STAGE_ENCOURAGEMENTS.length).toBeGreaterThanOrEqual(3)
    for (const item of EMPTY_STAGE_ENCOURAGEMENTS) {
      expect(item.id.trim().length).toBeGreaterThan(0)
      expect(item.headline.trim().length).toBeGreaterThan(5)
      expect(item.subline.trim().length).toBeGreaterThan(5)
    }

    const first = pickEmptyStageEncouragement(0)
    expect(pickEmptyStageEncouragement(EMPTY_STAGE_ENCOURAGEMENTS.length)).toEqual(first)
    expect(pickEmptyStageEncouragement(-EMPTY_STAGE_ENCOURAGEMENTS.length)).toEqual(first)
    expect(pickEmptyStageEncouragement(Number.NaN)).toEqual(first)
    expect(pickEmptyStageEncouragement(1)).toEqual(EMPTY_STAGE_ENCOURAGEMENTS[1])
  })
})
