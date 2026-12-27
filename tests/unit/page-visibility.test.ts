import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { observePageVisibility, PREFETCH_PIXELS, setPagePixelCost } from '../../src/renderer/src/features/reader/page-visibility'
import { computeCanvasRenderRatio, fitCanvasSize } from '../../src/renderer/src/features/reader/pdf-geometry'

// 合成滚动容器与交叉事件，独立验证页面调度，不依赖浏览器布局时序。
function box(top: number, bottom: number, width = 640) {
  const selection = { containsNode: vi.fn<(node: Element) => boolean>(() => false) }
  const ownerDocument = Object.assign(new EventTarget(), {
    getSelection: () => selection, activeElement: null as Element | null
  })
  const target = new EventTarget()
  return Object.assign(target, {
    clientWidth: width,
    clientHeight: bottom - top,
    ownerDocument,
    isConnected: true,
    contains: (node: Element | null) => node === target,
    getBoundingClientRect: vi.fn(() => ({ top, bottom }))
  })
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
  unobserve = vi.fn()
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
  test('600 页合成材料，150% 和 DPR 2 下仅分配可见页的像素，滚入时立即恢复完整画布', () => {
    const root = element(box(0, 700, 1200))
    const width = 612 * 1.5
    const height = 792 * 1.5
    const size = fitCanvasSize(width, height, computeCanvasRenderRatio(width, height, 1.5, 2))
    const cost = size.width * size.height
    expect(cost).toBeGreaterThan(PREFETCH_PIXELS)
    const selected = new Set<number>()
    const items = Array.from({ length: 600 }, (_, index) => {
      const top = (index - 299) * (height + 16) - 100
      const rect = box(top, top + height, width)
      const node = element(rect)
      const stop = observePageVisibility(root, node, false, value => {
        if (value) selected.add(index)
        else selected.delete(index)
      })
      setPagePixelCost(root, node, cost)
      return { rect, node, stop }
    })
    expect(intersections).toHaveLength(1)
    intersections[0].emit(items.map(({ node }, i) => ({ target: node, isIntersecting: i >= 298 && i <= 300 })))
    expect([...selected]).toEqual([299])
    expect(selected.size * cost).toBe(4_362_336)
    expect(3 * cost - selected.size * cost).toBe(8_724_672)
    // 不触发新交叉事件。下一页仅露出 1px 时，两页都必须渲染。
    items[299].rect.getBoundingClientRect.mockReturnValue({ top: -505, bottom: 683 })
    items[300].rect.getBoundingClientRect.mockReturnValue({ top: 699, bottom: 1887 })
    root.dispatchEvent(new Event('scroll'))
    expect([...selected]).toEqual([299, 300])
    items[299].rect.getBoundingClientRect.mockReturnValue({ top: -1200, bottom: -12 })
    items[300].rect.getBoundingClientRect.mockReturnValue({ top: 4, bottom: 1192 })
    root.dispatchEvent(new Event('scroll'))
    expect([...selected]).toEqual([300])
    expect(items.filter(item => item.rect.getBoundingClientRect.mock.calls.length)).toHaveLength(3)
    items.forEach(item => item.stop())
    expect(intersections[0].disconnect).toHaveBeenCalledTimes(1)
    expect(resizes[0].disconnect).toHaveBeenCalledTimes(1)
  })

  test('近页优先，选区和焦点不参与淘汰，DPI 变化和移除后不保留旧订阅', async () => {
    const boxRoot = box(0, 700)
    const root = element(boxRoot)
    const a = element(box(-700, -210))
    const b = element(box(712, 1202))
    const onA = vi.fn()
    const onB = vi.fn()
    const stopA = observePageVisibility(root, a, false, onA)
    const stopB = observePageVisibility(root, b, false, onB)
    for (const node of [a, b]) setPagePixelCost(root, node, PREFETCH_PIXELS)
    intersections[0].emit([a, b].map(target => ({ target, isIntersecting: true })))
    expect(onA).toHaveBeenLastCalledWith(false)
    expect(onB).toHaveBeenLastCalledWith(true)
    const selection = boxRoot.ownerDocument.getSelection()
    selection.containsNode.mockImplementation(node => node === a)
    boxRoot.ownerDocument.dispatchEvent(new Event('selectionchange'))
    expect(onA).toHaveBeenLastCalledWith(true)
    selection.containsNode.mockReturnValue(false)
    boxRoot.ownerDocument.activeElement = a
    root.dispatchEvent(new Event('scroll'))
    expect(onA).toHaveBeenLastCalledWith(true)
    boxRoot.ownerDocument.activeElement = null
    root.dispatchEvent(new Event('scroll'))
    expect(onA).toHaveBeenLastCalledWith(false)
    setPagePixelCost(root, b, PREFETCH_PIXELS + 1)
    await Promise.resolve()
    expect(onB).toHaveBeenLastCalledWith(false)
    expect(onA).toHaveBeenLastCalledWith(true)
    setPagePixelCost(root, a, PREFETCH_PIXELS + 1)
    const calls = boxRoot.getBoundingClientRect.mock.calls.length
    stopA()
    stopB()
    root.dispatchEvent(new Event('scroll'))
    boxRoot.ownerDocument.dispatchEvent(new Event('selectionchange'))
    await Promise.resolve()
    expect(boxRoot.getBoundingClientRect).toHaveBeenCalledTimes(calls)
  })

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
