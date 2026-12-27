import { describe, expect, it } from 'vitest'
import type { PageLayoutResult } from '../../src/renderer/src/features/reader/layout-analysis'
import {
  collectSelectedTranslatedSentences,
  isCurrentTranslationDraft,
  toTranslationSvgRect,
  translatedSentenceQuote
} from '../../src/renderer/src/features/translation/translation-selection'

// 合成选区，模拟 Chromium 的 Range 端点与相交节点，不依赖真实桌面。
const rect = { x: 12, y: 20, width: 100, height: 12 }
const formula = { token: '⟪M1⟫', fallbackText: 'E = mc²', displayRect: rect, baselineY: 30, lineFontSize: 12 }
const textNode = (textContent: string) => ({ nodeName: '#text', textContent })
const prefix = textNode('起始。公式 ')
const image = { nodeName: 'IMG', alt: formula.fallbackText }
const suffix = textNode(' 的含义。尾部')
const nextPage = textNode('另一页的内容。')

function select({ crossPage = false, formulaOnly = false, backward = false } = {}) {
  const spans = [[prefix, image, suffix], [nextPage]].map((childNodes, index) => ({
    isConnected: true,
    nodeName: 'SPAN',
    childNodes,
    dataset: { sourceSentenceIds: 's' + index, blockKey: 'b' + index },
    closest: () => ({ dataset: { pageNumber: String(index + 1) } })
  }))
  const end = crossPage ? nextPage : suffix
  const range = {
    startContainer: prefix, startOffset: formulaOnly ? prefix.textContent.length : 3,
    endContainer: end, endOffset: formulaOnly ? 0 : 5,
    intersectsNode: (node: unknown) => crossPage || (node !== nextPage && node !== spans[1])
  }
  const root = { contains: () => true, querySelectorAll: () => spans }
  const selection = {
    rangeCount: 1, isCollapsed: false,
    anchorNode: backward ? end : prefix, focusNode: backward ? prefix : end,
    getRangeAt: () => range
  }
  const layout: PageLayoutResult = {
    pageNumber: 1, naturalWidth: 500, naturalHeight: 600, columnCount: 1,
    bodyFontSize: 10, hasText: true, blocks: [], filteredItems: [],
    sentences: [{
      id: 's0', blockId: 'b0', pageNumber: 1, order: 0, columnIndex: 0, blockKind: 'paragraph',
      text: 'Synthetic formula.', rects: [rect], displayRects: [rect], bounds: rect,
      displayBounds: rect, fragments: [], crossColumn: false
    }]
  }
  const second = {
    ...layout, pageNumber: 2,
    sentences: [{ ...layout.sentences[0], id: 's1', pageNumber: 2, blockId: 'b1', rects: [{ ...rect, y: 500 }] }]
  }
  return collectSelectedTranslatedSentences(root as unknown as HTMLElement, selection as unknown as Selection,
    new Map([[1, layout], [2, second]]))
}

describe('译文批注与校对', () => {
  it.each([0.5, 0.82, 1, 1.5])('合成动画缩放 %s 时重绘仍保留原有 SVG 坐标', scale => {
    const matrix = { a: scale, d: scale, e: 96.5, f: -820.25 }
    const projected = toTranslationSvgRect({
      left: matrix.e + 42 * scale, top: matrix.f + 212 * scale,
      width: 140 * scale, height: 20 * scale
    }, matrix)
    expect(projected.x).toBeCloseTo(42)
    expect(projected.y).toBeCloseTo(212)
    expect(projected.width).toBeCloseTo(140)
    expect(projected.height).toBeCloseTo(20)
  })

  it.each([false, true])('跨页摘录保持文档顺序，坐标与句子归属各自页面，逆向选择为 %s', backward => {
    expect(select({ crossPage: true, backward })).toMatchObject({
      pageNumber: 1, sentenceIds: ['s0'], blockKeys: ['b0'], sourceRects: [rect],
      selectedText: '公式 E = mc² 的含义。尾部 另一页的内',
      additionalPages: [{ pageNumber: 2, sentenceIds: ['s1'], rects: [{ ...rect, y: 500 }] }]
    })
  })

  it('手动拖选保留起止偏移及行内公式，仅选中公式也可以摘录', () => {
    expect(select()?.selectedText).toBe('公式 E = mc² 的含义。')
    expect(select({ formulaOnly: true })?.selectedText).toBe('E = mc²')
  })

  it('点击译句时还原行内公式，内部标记不进入摘录', () => {
    expect(translatedSentenceQuote('公式 ⟪M1⟫ 的含义。', [formula])).toBe('公式 E = mc² 的含义。')
    expect(translatedSentenceQuote('未识别的标记⟪M2⟫。', [formula])).toBe('未识别的标记。')
  })

  it('重新加载同一记录保留草稿，切换语言、清空缓存或改写译文丢弃原草稿', () => {
    const record = {
      blockId: 'p1-b1', sourceHash: 'synthetic', translatedText: 'OK', providerSignature: 'test|zh-CN', updatedAt: ''
    }
    expect(isCurrentTranslationDraft(record, { ...record })).toBe(true)
    expect(isCurrentTranslationDraft(record, { ...record, providerSignature: 'test|ja' })).toBe(false)
    expect(isCurrentTranslationDraft(record, { ...record, translatedText: '完成' })).toBe(false)
    expect(isCurrentTranslationDraft(record, undefined)).toBe(false)
  })
})
