import { afterEach, expect, test, vi } from 'vitest'
import {
  OPEN_TABS_STORAGE_KEY, readSplitPanes, readTabIds
} from '../../src/renderer/src/features/workspace/workspace-storage'

afterEach(() => { vi.unstubAllGlobals() })

test('合成历史布局保留同文献多栏、权重与模式，过滤重复栏位和无效标签', () => {
  const panes = [
    { id: 'p1', documentId: 'a', weight: 1.5, viewMode: 'dual' },
    { id: 'p2', documentId: 'a', weight: 0, viewMode: 'bad' },
    { id: 'p2', documentId: 'b', weight: 1 }, null, {}
  ]
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => JSON.stringify(key === OPEN_TABS_STORAGE_KEY ? ['a', 'a', '', 1, 'b'] : panes)
  })
  expect(readTabIds()).toEqual(['a', 'b'])
  expect(readSplitPanes()).toEqual([panes[0], { id: 'p2', documentId: 'a', weight: 1 }])
})

test('存储不可用或损坏时不阻塞打开工作区', () => {
  for (const getItem of [() => '{', () => { throw new Error('存储不可用') }]) {
    vi.stubGlobal('localStorage', { getItem, removeItem: vi.fn() })
    expect(readTabIds()).toEqual([])
    expect(readSplitPanes()).toEqual([])
  }
})
