import { expect, test } from 'vitest'
import { buildExplanationNote, captureExplanation } from '../../src/renderer/src/features/study/explanation-note'

test('合成同页改选与分栏切换不改变原解析摘录的页码、句子和矩形', () => {
  const current = {
    documentId: 'synthetic-a', paneId: 'left', pageNumber: 3, quoteText: 'Sentence A',
    contextText: '', isFormulaLikely: false, sentenceIds: ['sA'], blockKeys: ['bA'],
    sourceRects: [{ x: 10, y: 60, width: 55, height: 11 }],
    additionalPages: [{ pageNumber: 4, rects: [{ x: 10, y: 600, width: 50, height: 16 }], sentenceIds: ['s4'] }]
  }
  const captured = captureExplanation(current)
  current.sourceRects[0].x = 80
  current.additionalPages[0].rects[0].x = 90
  current.sentenceIds[0] = 'sB'
  current.quoteText = 'Sentence B'
  const note = buildExplanationNote(captured, '合成解析 A', {
    documentId: 'synthetic-b', getLayouts: () => { throw new Error('不得借用其他文献的布局') }
  })
  expect(note).toMatchObject({
    documentId: 'synthetic-a', pageNumber: 3, quoteText: 'Sentence A', note: '合成解析 A',
    sentenceIds: ['sA'], rects: [{ x: 10, y: 60, width: 55, height: 11 }],
    additionalPages: [{ pageNumber: 4, rects: [{ x: 10, y: 600, width: 50, height: 16 }], sentenceIds: ['s4'] }]
  })
})

test('从合成批注第二页打开解读时恢复完整锚点，换文献时不得复用', () => {
  const rects = [{ x: 2, y: 90, width: 30, height: 14 }]
  const extra = { pageNumber: 2, rects, sentenceIds: ['b'] }
  const record = { documentId: 'synthetic', pageNumber: 1, quoteText: 'A B', rects: [{ ...rects[0], y: 10 }],
    sentenceIds: ['a'], additionalPages: [extra] }
  const selection = { paneId: 'left', documentId: 'synthetic', pageNumber: 2, quoteText: 'A B', sourceRects: rects, sentenceIds: ['b'] }
  expect(captureExplanation(selection, record)).toMatchObject(record)
  expect(captureExplanation({ ...selection, documentId: 'other' }, record).pageNumber).toBe(2)
})

test('缺失定位且页面不可用时不在左下角伪造批注', () => {
  expect(() => buildExplanationNote({
    documentId: 'synthetic', paneId: 'left', pageNumber: 1, quoteText: 'Synthetic',
    rects: [], sentenceIds: []
  }, '合成解析', null)).toThrow('无法定位原选区')
})
