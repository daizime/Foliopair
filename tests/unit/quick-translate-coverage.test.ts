import { describe, expect, it } from 'vitest'
import {
  computeStableTranslationBlockKey,
  hashTranslationBlockSource,
  type AnalyzedBlock,
  type PageLayoutResult
} from '../../src/renderer/src/features/reader/layout-analysis'
import { resolveAlignedPageTranslation } from '../../src/renderer/src/features/study/quick-translate-rules'

// 合成论文选区，第二段很短，但否定了第一段结论的普适性。
function selectionFixture() {
  const source = ['The throughput degrades under contention.', 'Not always.']
  const translated = ['在争用下吞吐量会下降。', '并非总是如此。']
  const blocks = source.map((text, order): AnalyzedBlock => {
    const rect = { x: 20, y: 400 - order * 20, width: 180, height: 12 }
    const id = `b${order}`
    const shared = { pageNumber: 1, order, columnIndex: 0, bounds: rect, displayBounds: rect }
    return {
      ...shared, id, kind: 'paragraph', fontSize: 10, isBold: false,
      sentences: [{
        ...shared, id: `s${order}`, blockId: id, blockKind: 'paragraph', text,
        rects: [rect], displayRects: [rect], fragments: [], crossColumn: false
      }]
    }
  })
  const layout: PageLayoutResult = {
    pageNumber: 1, naturalWidth: 500, naturalHeight: 600, columnCount: 1,
    bodyFontSize: 10, hasText: true, blocks, sentences: blocks.flatMap(block => block.sentences), filteredItems: []
  }
  const blockKeys = blocks.map(computeStableTranslationBlockKey)
  const pageTranslations = new Map(blockKeys.map((blockId, i) => [blockId, {
    blockId, sourceHash: hashTranslationBlockSource(source[i]), translatedText: translated[i],
    providerSignature: 'synthetic', updatedAt: new Date(0).toISOString()
  }]))
  return {
    selectedText: source.join(' '), sentenceIds: ['s0', 's1'], blockKeys, layout,
    pageTranslations, mode: 'short-sentence' as const
  }
}

describe('跨段划选复用整句译文', () => {
  it('全部命中时按页面顺序保留短限定句', () => {
    const input = selectionFixture()
    input.sentenceIds.reverse()
    input.blockKeys.reverse()
    expect(resolveAlignedPageTranslation(input).reusablePageTranslation)
      .toBe('在争用下吞吐量会下降。 并非总是如此。')
  })

  it.each(['缺失', '过期', '空白'])('第二段缓存%s时不把第一段当作完整译文', reason => {
    const input = selectionFixture()
    const key = input.blockKeys[1]
    const record = input.pageTranslations.get(key)!
    if (reason === '缺失') input.pageTranslations.delete(key)
    if (reason === '过期') record.sourceHash = 'stale'
    if (reason === '空白') record.translatedText = '  '
    expect(resolveAlignedPageTranslation(input).reusablePageTranslation).toBeUndefined()
  })

  it('句子和段落定位数据只包含第一段时不丢弃选区的尾句', () => {
    const input = selectionFixture()
    input.blockKeys.pop()
    input.sentenceIds.pop()
    expect(resolveAlignedPageTranslation(input).reusablePageTranslation).toBeUndefined()
  })
})
