import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { observePageVisibility } from '../../src/renderer/src/features/reader/page-visibility'

// 合成滚动容器与交叉事件，独立验证页面调度，不依赖浏览器布局时序。
function box(top: number, bottom: number, width = 640) {
  return {
    clientWidth: width,
    clientHeight: bottom - top,
    getBoundingClientRect: vi.fn(() => ({ top, bottom }))
  }
}

function element(rect: ReturnType<typeof box>): HTMLElement {
  return rect as unknown as HTMLElement
}

const intersections: Intersection[] = []
const resizes: Resize[] = []

class Intersection {
  observe = vi.fn()
  unobserve = vi.fn()
  disconnect = vi.fn()
  takeRecords = vi.fn(() => [])

  constructor(
    readonly emit: (entries: { target: HTMLElement; isIntersecting: boolean }[]) => void,
    readonly options: IntersectionObserverInit
  ) {
    intersections.push(this)
  }
}

class Resize {
  observe = vi.fn()
  disconnect = vi.fn()
  constructor(readonly emit: () => void) {
    resizes.push(this)
  }
}

beforeEach(() => {
  intersections.length = 0
  resizes.length = 0
  vi.stubGlobal('IntersectionObserver', Intersection)
  vi.stubGlobal('ResizeObserver', Resize)
})
afterEach(() => vi.unstubAllGlobals())

describe('PDF 页面可见性', () => {
  test('同一容器共用一组观察器，分屏独立，移除最后一页才释放', () => {
    const root = element(box(0, 500))
    const first = element(box(0, 100))
    const second = element(box(110, 210))
    const a = vi.fn()
    const b = vi.fn()
    const stopA = observePageVisibility(root, first, false, a)
    const stopB = observePageVisibility(root, second, false, b)
    const stopOther = observePageVisibility(element(box(0, 500)), element(box(0, 100)), false, vi.fn())
    expect(intersections).toHaveLength(2)
    expect(resizes).toHaveLength(2)
    const [observer, other] = intersections
    expect(observer.options).toEqual({ root, rootMargin: '800px 0px' })
    expect(observer.observe).toHaveBeenCalledTimes(2)
    expect(resizes[0].observe).toHaveBeenCalledExactlyOnceWith(root)
    observer.emit([{ target: first, isIntersecting: true }, { target: second, isIntersecting: false }])
    expect(a).toHaveBeenCalledExactlyOnceWith(true)
    expect(b).toHaveBeenCalledExactlyOnceWith(false)
    stopA()
    stopA()
    expect(observer.unobserve).toHaveBeenCalledExactlyOnceWith(first)
    expect(observer.disconnect).not.toHaveBeenCalled()
    observer.emit([{ target: first, isIntersecting: false }, { target: second, isIntersecting: true }])
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenLastCalledWith(true)
    stopB()
    expect(observer.disconnect).toHaveBeenCalledTimes(1)
    expect(resizes[0].disconnect).toHaveBeenCalledTimes(1)
    expect(other.disconnect).not.toHaveBeenCalled()
    stopOther()
    const stopNew = observePageVisibility(root, first, false, a)
    expect(intersections).toHaveLength(3)
    stopNew()
  })

  test('折叠时只保留兜底页，展开后按 800px 边界恢复并释放远页', () => {
    const root = box(100, 600)
    const near = element(box(1400, 1500))
    const far = element(box(-900, -701))
    const a = vi.fn()
    const b = vi.fn()
    const stopA = observePageVisibility(element(root), near, false, a)
    const stopB = observePageVisibility(element(root), far, true, b)
    const [observer] = intersections
    observer.emit([{ target: near, isIntersecting: true }, { target: far, isIntersecting: false }])
    root.clientWidth = 2
    resizes[0].emit()
    observer.emit([{ target: near, isIntersecting: true }, { target: far, isIntersecting: false }])
    expect(a.mock.calls).toEqual([[true], [false]])
    expect(b.mock.calls).toEqual([[false], [true]])
    root.clientWidth = 500
    resizes[0].emit()
    resizes[0].emit()
    expect(a.mock.calls).toEqual([[true], [false], [true]])
    expect(b.mock.calls).toEqual([[false], [true], [false]])
    expect(root.getBoundingClientRect).toHaveBeenCalledTimes(1)
    stopA()
    stopB()
  })

  test('初始折叠以及更换当前页时立即重算兜底，不依赖交叉事件', () => {
    const root = element(box(0, 0))
    const first = element(box(0, 100))
    const a = vi.fn()
    const stopA = observePageVisibility(root, first, true, a)
    const stopB = observePageVisibility(root, element(box(110, 210)), false, vi.fn())
    expect(a).toHaveBeenCalledExactlyOnceWith(true)
    stopA()
    const stopNew = observePageVisibility(root, first, false, a)
    expect(a.mock.calls).toEqual([[true], [false]])
    expect(intersections).toHaveLength(1)
    stopNew()
    stopB()
  })
})
