import { describe, expect, test } from 'vitest'
import type { AnnotationRecord } from '../../src/shared/contracts'
import type { PageLayoutResult } from '../../src/renderer/src/features/reader/layout-analysis'
import { reduceRightSentenceSelect } from '../../src/renderer/src/features/translation/pane-translation-helpers'
import {
  listAnnotationsForSentenceIds,
  pickAnnotationForSentenceIds,
  resolveAnnotationSentenceIds,
  resolvePageAnnotations
} from '../../src/renderer/src/features/translation/translation-annotations'

// 合成版面与批注数据（仅用于单元测试）
function makeSyntheticLayout(): PageLayoutResult {
  const s1Rect = { x: 54, y: 650, width: 220, height: 14 }
  const s2Rect = { x: 54, y: 626, width: 220, height: 14 }
  const s3Rect = { x: 54, y: 602, width: 220, height: 14 }
  const s1Display = { x: 54, y: 128, width: 220, height: 14 }
  const s2Display = { x: 54, y: 152, width: 220, height: 14 }
  const s3Display = { x: 54, y: 176, width: 220, height: 14 }
  const sentences = [
    {
      id: 'p1-s1',
      blockId: 'p1-b1',
      pageNumber: 1,
      order: 1,
      text: 'First sentence on rigid boundary.',
      bounds: s1Rect,
      displayBounds: s1Display,
      rects: [s1Rect],
      displayRects: [s1Display],
      fragments: [],
      columnIndex: 0,
      crossColumn: false,
      blockKind: 'paragraph' as const
    },
    {
      id: 'p1-s2',
      blockId: 'p1-b1',
      pageNumber: 1,
      order: 2,
      text: 'Second sentence on memory spikes.',
      bounds: s2Rect,
      displayBounds: s2Display,
      rects: [s2Rect],
      displayRects: [s2Display],
      fragments: [],
      columnIndex: 0,
      crossColumn: false,
      blockKind: 'paragraph' as const
    },
    {
      id: 'p1-s3',
      blockId: 'p1-b1',
      pageNumber: 1,
      order: 3,
      text: 'Third sentence on co-scaled resources.',
      bounds: s3Rect,
      displayBounds: s3Display,
      rects: [s3Rect],
      displayRects: [s3Display],
      fragments: [],
      columnIndex: 0,
      crossColumn: false,
      blockKind: 'paragraph' as const
    }
  ]

  return {
    pageNumber: 1,
    naturalWidth: 612,
    naturalHeight: 792,
    columnCount: 1,
    bodyFontSize: 11,
    hasText: true,
    blocks: [
      {
        id: 'p1-b1',
        pageNumber: 1,
        columnIndex: 0,
        order: 1,
        kind: 'paragraph',
        bounds: { x: 54, y: 602, width: 220, height: 62 },
        displayBounds: { x: 54, y: 128, width: 220, height: 62 },
        fontSize: 11,
        isBold: false,
        sentences
      }
    ],
    sentences,
    filteredItems: []
  }
}

function makeAnnotation(overrides: Partial<AnnotationRecord> & { id: string }): AnnotationRecord {
  return {
    id: overrides.id,
    documentId: 'doc-1',
    pageNumber: 1,
    color: overrides.color ?? 'yellow',
    quoteText: overrides.quoteText ?? 'First sentence on rigid boundary.',
    note: overrides.note ?? '',
    rects: overrides.rects ?? [{ x: 54, y: 650, width: 220, height: 14 }],
    sentenceIds: overrides.sentenceIds ?? ['p1-s1'],
    createdAt: overrides.createdAt ?? '2026-12-15T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-15T10:00:00.000Z'
  }
}

describe('translation-annotations（合成数据双向批注映射）', () => {
  test('直接命中 sentenceIds，且过滤掉失效句子 ID', () => {
    const layout = makeSyntheticLayout()
    const ann = makeAnnotation({
      id: 'ann-direct',
      sentenceIds: ['p1-s2', 'stale-id']
    })
    expect(resolveAnnotationSentenceIds(ann, layout)).toEqual(['p1-s2'])
  })

  test('旧版仅有 rects 无 sentenceIds 的批注能按几何坐标自动恢复对应译文句', () => {
    const layout = makeSyntheticLayout()
    const legacy = makeAnnotation({
      id: 'ann-legacy',
      sentenceIds: [],
      rects: [{ x: 60, y: 626, width: 120, height: 14 }],
      quoteText: 'Second sentence on memory spikes.'
    })
    expect(resolveAnnotationSentenceIds(legacy, layout)).toEqual(['p1-s2'])
  })

  test('无 rects 且无 sentenceIds 的通用笔记不污染译文页高亮', () => {
    const layout = makeSyntheticLayout()
    const general = makeAnnotation({
      id: 'ann-general',
      rects: [],
      sentenceIds: []
    })
    expect(resolvePageAnnotations([general], layout)).toEqual([])
  })

  test('嵌套/重叠批注按范围越窄优先、同范围按最新更新时间优先，且支持再次点击循环切换', () => {
    const layout = makeSyntheticLayout()
    const wide = makeAnnotation({
      id: 'ann-wide',
      color: 'yellow',
      sentenceIds: ['p1-s1', 'p1-s2', 'p1-s3'],
      note: '整段笔记',
      updatedAt: '2026-12-15T12:00:00.000Z'
    })
    const singleOlder = makeAnnotation({
      id: 'ann-single-old',
      color: 'blue',
      sentenceIds: ['p1-s2'],
      note: '单句旧笔记',
      updatedAt: '2026-12-15T10:00:00.000Z'
    })
    const singleNewer = makeAnnotation({
      id: 'ann-single-new',
      color: 'pink',
      sentenceIds: ['p1-s2'],
      note: '单句新笔记',
      updatedAt: '2026-12-15T11:00:00.000Z'
    })

    const resolved = resolvePageAnnotations([wide, singleOlder, singleNewer], layout)
    const ordered = listAnnotationsForSentenceIds(['p1-s2'], resolved).map(item => item.annotation.id)
    expect(ordered).toEqual(['ann-single-new', 'ann-single-old', 'ann-wide'])

    expect(pickAnnotationForSentenceIds(['p1-s2'], resolved, null)?.id).toBe('ann-single-new')
    expect(pickAnnotationForSentenceIds(['p1-s2'], resolved, 'ann-single-new')?.id).toBe('ann-single-old')
    expect(pickAnnotationForSentenceIds(['p1-s2'], resolved, 'ann-single-old')?.id).toBe('ann-wide')
    expect(pickAnnotationForSentenceIds(['p1-s2'], resolved, 'ann-wide')?.id).toBe('ann-single-new')
    expect(pickAnnotationForSentenceIds(['p1-s1'], resolved, null)?.id).toBe('ann-wide')
  })

  test('reduceRightSentenceSelect 保留译文区选中的中文引文并在同句选区微调时更新', () => {
    let seq = 0
    const nextToken = () => ++seq

    const first = reduceRightSentenceSelect(
      null,
      {
        pageNumber: 1,
        sentenceIds: ['p1-s1'],
        blockKeys: ['b1'],
        sourceRects: [{ x: 54, y: 650, width: 220, height: 14 }],
        selectedText: '刚性边界',
        interaction: 'selection',
        commit: true,
        toggleIfSame: false
      },
      nextToken
    )
    expect(first.kind).toBe('set')
    if (first.kind !== 'set') throw new Error('expected set')
    expect(first.link.selectedText).toBe('刚性边界')

    const refined = reduceRightSentenceSelect(
      first.link,
      {
        pageNumber: 1,
        sentenceIds: ['p1-s1'],
        blockKeys: ['b1'],
        sourceRects: [{ x: 54, y: 650, width: 220, height: 14 }],
        selectedText: '单机资源的刚性边界',
        interaction: 'selection',
        commit: true,
        toggleIfSame: false
      },
      nextToken
    )
    expect(refined.kind).toBe('set')
    if (refined.kind !== 'set') throw new Error('expected set')
    expect(refined.link.selectedText).toBe('单机资源的刚性边界')
  })
})
