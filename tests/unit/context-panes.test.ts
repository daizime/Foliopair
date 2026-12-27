import { expect, test } from 'vitest'
import { selectContextPanes } from '../../src/renderer/src/features/study/context-panes'

const panes = ['left', 'right'].map(id => ({ pane: { id } }))

test('自由对话不会读取合成文献，空工作区不生成上下文', () => {
  expect(selectContextPanes(panes, 'right', 'free')).toEqual([])
  expect(selectContextPanes([], null, 'active')).toEqual([])
})

test('当前文献、已关闭分栏与多篇对比的范围保持一致', () => {
  expect(selectContextPanes(panes, 'right', 'active')).toEqual([panes[1]])
  expect(selectContextPanes(panes, 'closed', 'active')).toEqual([panes[0]])
  expect(selectContextPanes(panes, 'right', 'all-open')).toEqual(panes)
})
