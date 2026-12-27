import { expect, test } from 'vitest'
import { ReadingHistory, type ReadingPosition } from '../../src/renderer/src/features/reader/reading-history'
import { previewPages } from '../../src/renderer/src/features/translation/auto-translate'
import { recoveryHint } from '../../src/renderer/src/features/translation/translation-error'

function position(id: string, page: number): ReadingPosition {
  return { id, page, mode: 'dual', scale: 1.3, fraction: 0.47, left: 28 }
}

test('合成阅读历史：跨文献往返，保留页内位置，分叉后清空前进栈', () => {
  const history = new ReadingHistory()
  const a = position('a', 8)
  const b = position('b', 19)
  history.remember(a)
  history.remember(a)
  expect(history.travel('back', b)).toEqual(a)
  expect(history.can('back')).toBe(false)
  expect(history.travel('forward', a)).toEqual(b)
  history.travel('back', b)
  history.remember(position('c', 3))
  expect(history.can('forward')).toBe(false)
  history.prune(new Map([['a', true]]))
  expect(history.can('back')).toBe(false)
})

test('仅保留最近一百次跳转', () => {
  const history = new ReadingHistory()
  for (let page = 1; page <= 102; page++) history.remember(position('a', page))
  for (let page = 102; page >= 3; page--) expect(history.travel('back', null)?.page).toBe(page)
  expect(history.can('back')).toBe(false)
})

test('双栏预译当前页优先，不绕回、越界或接受无效页码', () => {
  expect(previewPages(18, 20)).toEqual([18, 19])
  expect(previewPages(20, 20)).toEqual([20])
  expect(previewPages(1, 1)).toEqual([1])
  for (const page of [0, 1.5, NaN, 22]) expect(previewPages(page, 20)).toEqual([])
})

test('合成引擎错误给出可操作建议，不将原错误带入建议', () => {
  expect(recoveryHint('HTTP 401 synthetic-key')).toContain('密钥')
  expect(recoveryHint('HTTP 429')).toContain('并发')
  expect(recoveryHint('系统安全加密不可用')).toContain('解锁')
  expect(recoveryHint('request timeout')).toContain('网络')
  expect(recoveryHint('HTTP 403 synthetic-key')).not.toContain('synthetic-key')
})
