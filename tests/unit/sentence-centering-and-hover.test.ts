import { describe, expect, test } from 'vitest'
import { computeHeaderOffsetPx } from '../../src/renderer/src/features/reader/header-offset'
import type { PageLayoutResult } from '../../src/renderer/src/features/reader/layout-analysis'
import {
  computeVisibleHoveredSourceSentence,
  reduceLeftSourceInteract,
  reduceRightSentenceSelect,
  resolveLeftSourceHover,
  resolveRightSentenceHover,
  sameHoveredSentenceLink,
  type ActiveSentenceLink
} from '../../src/renderer/src/features/translation/pane-translation-helpers'
import {
  computeCenteringScrollTarget,
  computeColumnFocusScale,
  computeFlipZoomFrame,
  computeSmoothScrollDurationMs,
  easeOutQuart,
  resolveColumnFocusGeometry,
  resolvePanesToCenter,
  type ScrollContainerBox,
  type ViewportBox
} from '../../src/renderer/src/features/translation/sentence-centering'

function makeContainer(overrides: Partial<ScrollContainerBox> = {}): ScrollContainerBox {
  return {
    top: 100,
    left: 20,
    clientWidth: 600,
    clientHeight: 500,
    scrollTop: 400,
    scrollLeft: 100,
    scrollWidth: 600,
    scrollHeight: 2000,
    ...overrides
  }
}

function makeTarget(overrides: Partial<ViewportBox> = {}): ViewportBox {
  return {
    top: 340,
    bottom: 360,
    left: 280,
    right: 360,
    width: 80,
    height: 20,
    ...overrides
  }
}

function makeSyntheticLayout(pageNumber = 1): PageLayoutResult {
  const s1Rect = { x: 54, y: 650, width: 180, height: 14 }
  const s2Rect = { x: 54, y: 620, width: 190, height: 14 }
  return {
    pageNumber,
    naturalWidth: 612,
    naturalHeight: 792,
    columnCount: 2,
    bodyFontSize: 10.5,
    hasText: true,
    filteredItems: [],
    sentences: [
      {
        id: `p${pageNumber}-s1`,
        pageNumber,
        order: 1,
        blockId: 'b1',
        blockKind: 'paragraph',
        columnIndex: 1,
        text: 'First synthetic sentence.',
        rects: [s1Rect],
        displayRects: [{ x: 54, y: 128, width: 180, height: 14 }],
        bounds: s1Rect,
        displayBounds: { x: 54, y: 128, width: 180, height: 14 },
        fragments: [],
        crossColumn: false
      },
      {
        id: `p${pageNumber}-s2`,
        pageNumber,
        order: 2,
        blockId: 'b1',
        blockKind: 'paragraph',
        columnIndex: 1,
        text: 'Second synthetic sentence.',
        rects: [s2Rect],
        displayRects: [{ x: 54, y: 158, width: 190, height: 14 }],
        bounds: s2Rect,
        displayBounds: { x: 54, y: 158, width: 190, height: 14 },
        fragments: [],
        crossColumn: false
      }
    ],
    blocks: [
      {
        id: 'b1',
        pageNumber,
        order: 1,
        kind: 'paragraph',
        columnIndex: 1,
        fontSize: 10.5,
        isBold: false,
        bounds: { x: 54, y: 620, width: 190, height: 44 },
        displayBounds: { x: 54, y: 128, width: 190, height: 44 },
        sentences: [
          {
            id: `p${pageNumber}-s1`,
            pageNumber,
            order: 1,
            blockId: 'b1',
            blockKind: 'paragraph',
            columnIndex: 1,
            text: 'First synthetic sentence.',
            rects: [s1Rect],
            displayRects: [{ x: 54, y: 128, width: 180, height: 14 }],
            bounds: s1Rect,
            displayBounds: { x: 54, y: 128, width: 180, height: 14 },
            fragments: [],
            crossColumn: false
          },
          {
            id: `p${pageNumber}-s2`,
            pageNumber,
            order: 2,
            blockId: 'b1',
            blockKind: 'paragraph',
            columnIndex: 1,
            text: 'Second synthetic sentence.',
            rects: [s2Rect],
            displayRects: [{ x: 54, y: 158, width: 190, height: 14 }],
            bounds: s2Rect,
            displayBounds: { x: 54, y: 158, width: 190, height: 14 },
            fragments: [],
            crossColumn: false
          }
        ]
      }
    ]
  }
}

describe('sentence-centering: pure geometry and pane coordination', () => {
  test('computeCenteringScrollTarget centers off-center target in always mode and clamps to scroll bounds', () => {
    // 容器中心 Y = 100 + 250 = 350；目标中心 Y = 520 (+170) => desiredTop = 400 + 170 = 570
    const decision = computeCenteringScrollTarget(makeContainer(), makeTarget({ top: 510, bottom: 530 }), 'always')
    expect(decision).toEqual({ shouldScroll: true, top: 570, left: 100 })

    // 接近顶部无法再向上滚动时钳制到 0
    const clampedTop = computeCenteringScrollTarget(
      makeContainer({ scrollTop: 50 }),
      makeTarget({ top: 120, bottom: 140 }),
      'always'
    )
    expect(clampedTop).toEqual({ shouldScroll: true, top: 0, left: 100 })
  })

  test('computeCenteringScrollTarget scrolls horizontally only when scrollWidth overflows', () => {
    const decision = computeCenteringScrollTarget(
      makeContainer({ scrollWidth: 1400, scrollLeft: 100 }),
      makeTarget({ top: 340, bottom: 360, left: 500, right: 560, width: 60 }),
      'always'
    )
    // 容器中心 X = 20 + 300 = 320；目标中心 X = 530 (+210) => desiredLeft = 100 + 210 = 310
    expect(decision).toEqual({ shouldScroll: true, top: 400, left: 310 })
  })

  test('if-outside-middle-band avoids scrolling when target sits in comfortable band and centers when near edge', () => {
    // 垂直中带为 [100 + 140 = 240, 100 + 360 = 460]，目标在 300..320（中心 310）且边距充裕 -> 不滚动
    const calm = computeCenteringScrollTarget(makeContainer(), makeTarget({ top: 300, bottom: 320 }), 'if-outside-middle-band')
    expect(calm).toEqual({ shouldScroll: false, top: 400, left: 100 })

    // 贴近下边缘（中心 570 > 460）-> 柔和拉回居中
    const nearBottom = computeCenteringScrollTarget(makeContainer(), makeTarget({ top: 560, bottom: 580 }), 'if-outside-middle-band')
    expect(nearBottom).toEqual({ shouldScroll: true, top: 620, left: 100 })

    // 纵向在中心带但横向溢出且偏靠右侧（中心 590 > 20 + 600*0.75=470）-> 横向居中
    const nearRight = computeCenteringScrollTarget(
      makeContainer({ scrollWidth: 1400, scrollLeft: 100 }),
      makeTarget({ top: 340, bottom: 360, left: 570, right: 610, width: 40 }),
      'if-outside-middle-band'
    )
    expect(nearRight).toEqual({ shouldScroll: true, top: 400, left: 370 })
  })

  test('resolvePanesToCenter honors source, translation, dual locked, and dual unlocked modes', () => {
    expect(resolvePanesToCenter({ viewMode: 'source', scrollSyncLocked: true, origin: 'left' })).toEqual({
      centerLeft: true,
      centerRight: false
    })
    expect(resolvePanesToCenter({ viewMode: 'translation', scrollSyncLocked: true, origin: 'right' })).toEqual({
      centerLeft: false,
      centerRight: true
    })
    expect(resolvePanesToCenter({ viewMode: 'dual', scrollSyncLocked: true, origin: 'left' })).toEqual({
      centerLeft: true,
      centerRight: true
    })
    expect(resolvePanesToCenter({ viewMode: 'dual', scrollSyncLocked: true, origin: 'right' })).toEqual({
      centerLeft: true,
      centerRight: true
    })
    expect(resolvePanesToCenter({ viewMode: 'dual', scrollSyncLocked: false, origin: 'left' })).toEqual({
      centerLeft: true,
      centerRight: false
    })
    expect(resolvePanesToCenter({ viewMode: 'dual', scrollSyncLocked: false, origin: 'right' })).toEqual({
      centerLeft: false,
      centerRight: true
    })
  })

  test('resolveColumnFocusGeometry and computeColumnFocusScale zoom columns comfortably while capping oversized text', () => {
    const twoColLayout: PageLayoutResult = {
      pageNumber: 1,
      naturalWidth: 612,
      naturalHeight: 792,
      columnCount: 2,
      bodyFontSize: 10,
      hasText: true,
      filteredItems: [],
      sentences: [
        {
          id: 'c1-short',
          pageNumber: 1,
          order: 1,
          blockId: 'b-col1',
          blockKind: 'paragraph',
          columnIndex: 1,
          text: 'Yes.',
          rects: [{ x: 54, y: 650, width: 32, height: 12 }],
          displayRects: [{ x: 54, y: 130, width: 32, height: 12 }],
          bounds: { x: 54, y: 650, width: 32, height: 12 },
          displayBounds: { x: 54, y: 130, width: 32, height: 12 },
          fragments: [],
          crossColumn: false
        },
        {
          id: 'c2-body',
          pageNumber: 1,
          order: 2,
          blockId: 'b-col2',
          blockKind: 'paragraph',
          columnIndex: 2,
          text: 'Right column full paragraph line.',
          rects: [{ x: 316, y: 650, width: 242, height: 12 }],
          displayRects: [{ x: 316, y: 130, width: 242, height: 12 }],
          bounds: { x: 316, y: 650, width: 242, height: 12 },
          displayBounds: { x: 316, y: 130, width: 242, height: 12 },
          fragments: [],
          crossColumn: false
        }
      ],
      blocks: [
        {
          id: 'b-col1',
          pageNumber: 1,
          order: 1,
          kind: 'paragraph',
          columnIndex: 1,
          fontSize: 10,
          isBold: false,
          bounds: { x: 54, y: 620, width: 242, height: 42 },
          displayBounds: { x: 54, y: 130, width: 242, height: 42 },
          sentences: []
        },
        {
          id: 'b-col2',
          pageNumber: 1,
          order: 2,
          kind: 'paragraph',
          columnIndex: 2,
          fontSize: 10,
          isBold: false,
          bounds: { x: 316, y: 620, width: 242, height: 42 },
          displayBounds: { x: 316, y: 130, width: 242, height: 42 },
          sentences: []
        }
      ]
    }

    const clickCol1: ActiveSentenceLink = {
      pageNumber: 1,
      sentenceIds: ['c1-short'],
      blockKeys: ['b-col1'],
      sourceRects: [{ x: 54, y: 650, width: 32, height: 12 }],
      origin: 'left',
      suppressLeftOverlay: false,
      interaction: 'click'
    }
    const col1Geom = resolveColumnFocusGeometry(twoColLayout, clickCol1)
    expect(col1Geom).not.toBeNull()
    expect(col1Geom!.isMultiColumn).toBe(true)
    expect(col1Geom!.columnLeft).toBe(54)
    expect(col1Geom!.columnRight).toBe(296)
    expect(col1Geom!.columnWidth).toBe(242)

    // 双栏模式下视口宽 500px、初始 0.76x -> 按左栏宽 242pt 适度放大至 ~1.82x，既占满当前阅读栏又能把右栏挤出视野
    const dualScale = computeColumnFocusScale({
      layout: twoColLayout,
      activeLink: clickCol1,
      currentScale: 0.76,
      paneClientWidth: 500,
      viewMode: 'dual'
    })
    expect(dualScale).toBeCloseTo(1.82, 2)

    // 单栏宽视口 (1000px) 时，即使按栏宽可放大到 3.6x，也应受舒适字号上限 (19.5px/10pt = 1.95x) 限制以免字体过大难受
    const singleWideScale = computeColumnFocusScale({
      layout: twoColLayout,
      activeLink: clickCol1,
      currentScale: 1.0,
      paneClientWidth: 1000,
      viewMode: 'source'
    })
    expect(singleWideScale).toBe(1.95)

    // 已经达到更大倍率时不回缩，拖选文本时完全不触发缩放
    expect(
      computeColumnFocusScale({
        layout: twoColLayout,
        activeLink: clickCol1,
        currentScale: 2.0,
        paneClientWidth: 500,
        viewMode: 'dual'
      })
    ).toBeNull()
    expect(
      computeColumnFocusScale({
        layout: twoColLayout,
        activeLink: { ...clickCol1, interaction: 'selection' },
        currentScale: 0.76,
        paneClientWidth: 500,
        viewMode: 'dual'
      })
    ).toBeNull()

    // 单栏排版下点击短标题：栏宽取同列宽正文段落 (504pt) 而非短标题，适当放大裁去白边但不溢出裁字
    const singleColLayout: PageLayoutResult = {
      pageNumber: 1,
      naturalWidth: 612,
      naturalHeight: 792,
      columnCount: 1,
      bodyFontSize: 11,
      hasText: true,
      filteredItems: [],
      sentences: [
        {
          id: 's1-head',
          pageNumber: 1,
          order: 1,
          blockId: 'b-head',
          blockKind: 'heading',
          columnIndex: 0,
          text: '1. Intro',
          rects: [{ x: 54, y: 720, width: 60, height: 14 }],
          displayRects: [{ x: 54, y: 58, width: 60, height: 14 }],
          bounds: { x: 54, y: 720, width: 60, height: 14 },
          displayBounds: { x: 54, y: 58, width: 60, height: 14 },
          fragments: [],
          crossColumn: false
        }
      ],
      blocks: [
        {
          id: 'b-head',
          pageNumber: 1,
          order: 1,
          kind: 'heading',
          columnIndex: 0,
          fontSize: 14,
          isBold: true,
          bounds: { x: 54, y: 720, width: 60, height: 14 },
          displayBounds: { x: 54, y: 58, width: 60, height: 14 },
          sentences: []
        },
        {
          id: 'b-body',
          pageNumber: 1,
          order: 2,
          kind: 'paragraph',
          columnIndex: 0,
          fontSize: 11,
          isBold: false,
          bounds: { x: 54, y: 650, width: 504, height: 50 },
          displayBounds: { x: 54, y: 92, width: 504, height: 50 },
          sentences: []
        }
      ]
    }
    const singleColLink: ActiveSentenceLink = {
      pageNumber: 1,
      sentenceIds: ['s1-head'],
      blockKeys: ['b-head'],
      sourceRects: [{ x: 54, y: 720, width: 60, height: 14 }],
      origin: 'left',
      suppressLeftOverlay: false,
      interaction: 'click'
    }
    const singleGeom = resolveColumnFocusGeometry(singleColLayout, singleColLink)
    expect(singleGeom?.isMultiColumn).toBe(false)
    expect(singleGeom?.columnWidth).toBe(504)
    expect(
      computeColumnFocusScale({
        layout: singleColLayout,
        activeLink: singleColLink,
        currentScale: 0.76,
        paneClientWidth: 500,
        viewMode: 'dual'
      })
    ).toBeCloseTo(0.89, 2)
  })

  test('computeHeaderOffsetPx returns 0 when source pane is hidden or collapsed and exact offset when visible', () => {
    const visibleStyle = { display: 'flex', visibility: 'visible', opacity: '1' }
    expect(computeHeaderOffsetPx({ width: 520, height: 800, top: 80 }, 118, visibleStyle)).toBe(38)
    expect(computeHeaderOffsetPx({ width: 520, height: 800, top: 80 }, 80, visibleStyle)).toBe(0)

    // 纯译文模式左侧 .reader-panel 被收拢为 width: 0px 且 visibility: hidden，内部横幅折行撑高到 185/394px 时必须返回 0
    expect(
      computeHeaderOffsetPx(
        { width: 0, height: 826, top: 76 },
        470,
        { display: 'flex', visibility: 'hidden', opacity: '0' }
      )
    ).toBe(0)
    // 多开译文栏 .split-pane-source-slot 使用 opacity: 0 隐藏原文容器时同样返回 0
    expect(
      computeHeaderOffsetPx(
        { width: 420, height: 700, top: 76 },
        261,
        { display: 'flex', visibility: 'visible', opacity: '0' }
      )
    ).toBe(0)
  })

  test('easeOutQuart, computeSmoothScrollDurationMs, and computeFlipZoomFrame maintain zero-jump anchor and exact endpoint handoff', () => {
    expect(easeOutQuart(0)).toBe(0)
    expect(easeOutQuart(1)).toBe(1)
    expect(easeOutQuart(0.5)).toBeCloseTo(1 - Math.pow(0.5, 4), 6)

    expect(computeSmoothScrollDurationMs(0)).toBe(240)
    expect(computeSmoothScrollDurationMs(500)).toBe(300)
    expect(computeSmoothScrollDurationMs(5000)).toBe(380)

    // 验证 FLIP 首帧严格停在点击位置与旧倍率，终帧精确无偏移收敛至 scale=1, tx=0, ty=0
    const invScale = 0.76 / 1.82
    const startVx = 190
    const startVy = 620
    const endVx = 250
    const endVy = 400
    const baseOffsetX = -320
    const baseOffsetY = -980
    const localX = endVx - baseOffsetX
    const localY = endVy - baseOffsetY

    const f0 = computeFlipZoomFrame({
      invScale,
      startVx,
      startVy,
      endVx,
      endVy,
      baseOffsetX,
      baseOffsetY,
      localX,
      localY,
      progress: 0
    })
    expect(f0.scale).toBeCloseTo(invScale, 6)
    expect(baseOffsetX + f0.tx + localX * f0.scale).toBeCloseTo(startVx, 5)
    expect(baseOffsetY + f0.ty + localY * f0.scale).toBeCloseTo(startVy, 5)

    const fMid = computeFlipZoomFrame({
      invScale,
      startVx,
      startVy,
      endVx,
      endVy,
      baseOffsetX,
      baseOffsetY,
      localX,
      localY,
      progress: 0.5
    })
    expect(fMid.scale).toBeGreaterThan(invScale)
    expect(fMid.scale).toBeLessThan(1)
    const midVx = baseOffsetX + fMid.tx + localX * fMid.scale
    const midVy = baseOffsetY + fMid.ty + localY * fMid.scale
    expect(midVx).toBeGreaterThan(startVx)
    expect(midVx).toBeLessThan(endVx)
    expect(midVy).toBeLessThan(startVy)
    expect(midVy).toBeGreaterThan(endVy)

    const f1 = computeFlipZoomFrame({
      invScale,
      startVx,
      startVy,
      endVx,
      endVy,
      baseOffsetX,
      baseOffsetY,
      localX,
      localY,
      progress: 1
    })
    expect(f1.scale).toBeCloseTo(1, 6)
    expect(f1.tx).toBeCloseTo(0, 6)
    expect(f1.ty).toBeCloseTo(0, 6)
  })
})

describe('跨页选区（合成布局）', () => {
  const first = { pageNumber: 1, rect: { x: 60, y: 622, width: 80, height: 10 } }
  const last = { pageNumber: 2, rect: { x: 60, y: 652, width: 85, height: 10 } }
  const layouts = new Map([[1, makeSyntheticLayout()], [2, makeSyntheticLayout(2)]])
  const secondPage = { pageNumber: 2, sentenceIds: ['p2-s1'], rects: [last.rect] }
  const selectedText = 'Second synthetic sentence.\nFirst synthetic sentence.'

  test.each([false, true])('原文按页码选定首页与保留精确框，逆序上报=%s', reverse => {
    const regions = reverse ? [last, first] : [first, last]
    const event = { type: 'selection' as const, regions, selectedText }
    const drag = reduceLeftSourceInteract(null, { ...event, commit: false }, layouts, () => 1)
    if (drag.kind !== 'set') throw new Error('expected drag selection')
    expect(drag.link.focusToken).toBeUndefined()
    const release = reduceLeftSourceInteract(drag.link, event, layouts, () => 2)
    if (release.kind !== 'set') throw new Error('expected committed selection')
    expect(release.link).toMatchObject({
      pageNumber: 1,
      sentenceIds: ['p1-s2'],
      sourceRects: [first.rect],
      additionalPages: [secondPage],
      selectedText: 'Second synthetic sentence. First synthetic sentence.',
      focusToken: 2
    })
    expect(reduceLeftSourceInteract(release.link, event, layouts).kind).toBe('unchanged')
    const extended = { ...last, rect: { ...last.rect, width: 95 } }
    expect(reduceLeftSourceInteract(release.link, { ...event, regions: [first, extended] }, layouts).kind).toBe('set')
  })

  test('首尾页暂未分析时仍保留完整摘录和矩形，忽略空框', () => {
    const third = { ...last, pageNumber: 3 }
    const empty = { pageNumber: 4, rect: { ...last.rect, width: 0 } }
    const longText = 'a'.repeat(5000) + '\n尾段'
    const selection = reduceLeftSourceInteract(null, {
      type: 'selection', regions: [third, first, empty, last], selectedText: longText
    }, new Map([[2, makeSyntheticLayout(2)]]))
    if (selection.kind !== 'set') throw new Error('expected multi-page selection')
    expect(selection.link.pageNumber).toBe(1)
    expect(selection.link.sourceRects).toEqual([first.rect])
    expect(selection.link.sentenceIds).toEqual([])
    expect(selection.link.additionalPages).toEqual([secondPage, { pageNumber: 3, rects: [third.rect], sentenceIds: [] }])
    expect(selection.link.selectedText).toBe('a'.repeat(5000) + ' 尾段')
    const single = reduceLeftSourceInteract(selection.link, {
      type: 'selection', regions: [first], selectedText: longText
    }, layouts)
    if (single.kind !== 'set') throw new Error('expected single-page selection')
    expect(single.link.selectedText).toHaveLength(4001)
    expect(single.link).not.toHaveProperty('additionalPages')
  })

  test('超过页数上限时保留第 65 页，供批注入口提示分段', () => {
    const regions = Array.from({ length: 80 }, (_, index) => ({ ...first, pageNumber: 80 - index }))
    const selection = reduceLeftSourceInteract(null, { type: 'selection', regions, selectedText }, layouts)
    if (selection.kind !== 'set') throw new Error('expected multi-page selection')
    expect(selection.link.pageNumber).toBe(1)
    expect(selection.link.additionalPages).toHaveLength(64)
    expect(selection.link.additionalPages?.at(-1)?.pageNumber).toBe(65)
  })

  test('密集公式超过 200 框时保留溢出标志，避免存入只覆盖部分字符的批注', () => {
    const dense = Array.from({ length: 205 }, (_, x) => ({ pageNumber: 2, rect: { ...last.rect, x } }))
    const result = reduceLeftSourceInteract(null, {
      type: 'selection', regions: [first, ...dense], selectedText
    }, new Map())
    if (result.kind !== 'set') throw new Error('expected selection')
    expect(result.link.additionalPages?.[0].rects).toHaveLength(201)
  })

  test('跨页超长内容保留一位溢出标志，供批注入口提示分段', () => {
    const selection = reduceLeftSourceInteract(null, {
      type: 'selection', regions: [first, last], selectedText: '字'.repeat(65000)
    }, layouts)
    if (selection.kind !== 'set') throw new Error('expected multi-page selection')
    expect(selection.link.selectedText).toHaveLength(64001)
  })

  test('译文保留附加页，只有次页的句 ID 或框改变时也更新选区', () => {
    const input = {
      pageNumber: 1, sourceRects: [first.rect], sentenceIds: ['p1-s2'], blockKeys: ['b1'],
      selectedText, additionalPages: [secondPage]
    }
    const selection = reduceRightSentenceSelect(null, input)
    if (selection.kind !== 'set') throw new Error('expected translated selection')
    expect(selection.link.additionalPages).toBe(input.additionalPages)
    expect(reduceRightSentenceSelect(selection.link, input).kind).toBe('unchanged')
    for (const change of [{ sentenceIds: ['p2-s2'] }, { rects: [first.rect] }]) {
      expect(reduceRightSentenceSelect(selection.link, {
        ...input, additionalPages: [{ ...secondPage, ...change }]
      }).kind).toBe('set')
    }
  })
})

describe('pane-translation-helpers: dual hover vs click state and commit focus tokens', () => {
  test('point clicks issue focusToken once and toggle off without issuing a new token; drag commits only on release', () => {
    const layout = makeSyntheticLayout()
    const layouts = new Map<number, PageLayoutResult>([[1, layout]])
    let seq = 0
    const nextToken = (): number => {
      seq += 1
      return seq
    }

    // 单击句子 1 -> interaction='click', committed=true, token=1
    const click1 = reduceLeftSourceInteract(null, { type: 'point', pageNumber: 1, pdfPoint: { x: 80, y: 656 } }, layouts, nextToken)
    expect(click1.kind).toBe('set')
    if (click1.kind !== 'set') throw new Error('expected set')
    expect(click1.link.interaction).toBe('click')
    expect(click1.link.committed).toBe(true)
    expect(click1.link.focusToken).toBe(1)

    // 再次单击同句 -> clear 且不递增 focusToken
    const clickAgain = reduceLeftSourceInteract(
      click1.link,
      { type: 'point', pageNumber: 1, pdfPoint: { x: 80, y: 656 } },
      layouts,
      nextToken
    )
    expect(clickAgain).toEqual({ kind: 'clear' })
    expect(seq).toBe(1)

    // 拖拽中（commit: false）-> committed=false 且不递增 token
    const dragStep = reduceLeftSourceInteract(
      click1.link,
      {
        type: 'selection',
        regions: [{ pageNumber: 1, rect: { x: 60, y: 622, width: 80, height: 10 } }],
        selectedText: 'Second synthetic',
        commit: false
      },
      layouts,
      nextToken
    )
    expect(dragStep.kind).toBe('set')
    if (dragStep.kind !== 'set') throw new Error('expected set')
    expect(dragStep.link.interaction).toBe('selection')
    expect(dragStep.link.committed).toBe(false)
    expect(dragStep.link.focusToken).toBe(1)
    expect(seq).toBe(1)

    // 松手确认（commit: true，同句同选区但 prev.committed === false）-> 递增 token 触发一次中间带校验
    const releaseStep = reduceLeftSourceInteract(
      dragStep.link,
      {
        type: 'selection',
        regions: [{ pageNumber: 1, rect: { x: 60, y: 622, width: 80, height: 10 } }],
        selectedText: 'Second synthetic',
        commit: true
      },
      layouts,
      nextToken
    )
    expect(releaseStep.kind).toBe('set')
    if (releaseStep.kind !== 'set') throw new Error('expected set')
    expect(releaseStep.link.committed).toBe(true)
    expect(releaseStep.link.focusToken).toBe(2)

    // 已 committed 后重复 selectionchange -> unchanged
    const redundant = reduceLeftSourceInteract(
      releaseStep.link,
      {
        type: 'selection',
        regions: [{ pageNumber: 1, rect: { x: 60, y: 622, width: 80, height: 10 } }],
        selectedText: 'Second synthetic',
        commit: true
      },
      layouts,
      nextToken
    )
    expect(redundant).toEqual({ kind: 'unchanged', fromSelection: true })
    expect(seq).toBe(2)

    // 右侧拖拽中与松手同样遵守 token 提交语义
    const rightDrag = reduceRightSentenceSelect(
      null,
      {
        pageNumber: 1,
        sentenceIds: ['p1-s1'],
        blockKeys: ['b1'],
        sourceRects: [{ x: 54, y: 650, width: 180, height: 14 }],
        interaction: 'selection',
        commit: false,
        toggleIfSame: false
      },
      nextToken
    )
    expect(rightDrag.kind).toBe('set')
    if (rightDrag.kind !== 'set') throw new Error('expected set')
    expect(rightDrag.link.committed).toBe(false)
    expect(rightDrag.link.focusToken).toBeUndefined()
    expect(seq).toBe(2)

    const rightRelease = reduceRightSentenceSelect(
      rightDrag.link,
      {
        pageNumber: 1,
        sentenceIds: ['p1-s1'],
        blockKeys: ['b1'],
        sourceRects: [{ x: 54, y: 650, width: 180, height: 14 }],
        interaction: 'selection',
        commit: true,
        toggleIfSame: false
      },
      nextToken
    )
    expect(rightRelease.kind).toBe('set')
    if (rightRelease.kind !== 'set') throw new Error('expected set')
    expect(rightRelease.link.committed).toBe(true)
    expect(rightRelease.link.focusToken).toBe(3)
  })

  test('hover helpers resolve left/right sentences cleanly and suppress duplicate source overlay on active sentence', () => {
    const layout = makeSyntheticLayout()
    const layouts = new Map<number, PageLayoutResult>([[1, layout]])

    const leftHover = resolveLeftSourceHover({ pageNumber: 1, pdfPoint: { x: 80, y: 656 } }, layouts)
    expect(leftHover).toEqual({
      pageNumber: 1,
      sentenceIds: ['p1-s1'],
      sourceRects: [{ x: 54, y: 650, width: 180, height: 14 }],
      origin: 'left'
    })
    expect(resolveLeftSourceHover({ pageNumber: 1, pdfPoint: { x: 400, y: 100 } }, layouts)).toBeNull()

    const rightHover = resolveRightSentenceHover({
      pageNumber: 1,
      sentenceIds: ['p1-s2'],
      sourceRects: [{ x: 54, y: 620, width: 190, height: 14 }]
    })
    expect(sameHoveredSentenceLink(leftHover, rightHover)).toBe(false)
    expect(
      sameHoveredSentenceLink(rightHover, {
        pageNumber: 1,
        sentenceIds: ['p1-s2'],
        sourceRects: [],
        origin: 'right'
      })
    ).toBe(true)

    const activeS1: ActiveSentenceLink = {
      pageNumber: 1,
      sentenceIds: ['p1-s1'],
      blockKeys: ['b1'],
      sourceRects: [{ x: 54, y: 650, width: 180, height: 14 }],
      origin: 'left',
      suppressLeftOverlay: false
    }
    // 悬浮已点击的 s1 时，隐藏原文侧悬浮底色，防止与框选叠层重合变深
    expect(computeVisibleHoveredSourceSentence(leftHover, activeS1, layouts)).toBeNull()
    // 悬浮到另一句 s2 时，保留 s1 框选并显示 s2 悬停底色
    expect(computeVisibleHoveredSourceSentence(rightHover, activeS1, layouts)).toEqual({
      pageNumber: 1,
      rects: [{ x: 54, y: 620, width: 190, height: 14 }]
    })
  })
})
