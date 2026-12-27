import { expect, test } from 'vitest'
import { annotationPageLabel, annotationsByPage } from '../../src/shared/annotation-pages'
import { createAnnotationInputSchema } from '../../src/shared/schemas'
import { formatAnnotationsMarkdown } from '../../src/main/services/annotation-export'
import type { AnnotationRecord } from '../../src/shared/contracts'

const anchor = {
  pageNumber: 2, rects: [{ x: 20, y: 320, width: 100, height: 20 }], sentenceIds: ['s2']
}
const input = {
  documentId: '1c98501c-1b2a-46c7-8c8e-44d3abc9cd60', color: 'blue' as const, quoteText: '合成的跨页选区',
  pageNumber: 1, rects: [{ x: 15, y: 24, width: 80, height: 10 }], sentenceIds: ['s1'], additionalPages: [anchor]
}

test('跨页批注在各页使用本页坐标，抽屉和 Markdown 保留同一条记录', () => {
  const record: AnnotationRecord = { ...input, id: 'sample', note: '合成笔记', createdAt: '', updatedAt: '' }
  const parts = annotationsByPage([record])
  expect(parts.get(1)?.[0]).toBe(record)
  expect(parts.get(2)).toMatchObject([{ ...anchor, id: record.id, color: record.color }])
  expect(annotationPageLabel({ ...record, additionalPages: [anchor, { ...anchor, pageNumber: 4 }] })).toBe('第 1–2、4 页')
  const text = formatAnnotationsMarkdown({ displayTitle: '合成文献', originalFilename: 'test.pdf' }, [record])
  expect(text).toContain('第 1–2 页')
  expect(text.split('合成笔记')).toHaveLength(2)
})

test('跨页契约接受两页长摘录，拒绝重叠页号、缺失坐标、空数组和越界', () => {
  expect(createAnnotationInputSchema.parse({ ...input, quoteText: 'a'.repeat(5000) })).toMatchObject({ additionalPages: [anchor] })
  for (const additionalPages of [[], [anchor, anchor], [{ ...anchor, pageNumber: 1 }], [{ ...anchor, rects: [] }]]) {
    expect(createAnnotationInputSchema.safeParse({ ...input, additionalPages }).success).toBe(false)
  }
  expect(createAnnotationInputSchema.safeParse({ ...input, quoteText: 'a'.repeat(64001) }).success).toBe(false)
})
