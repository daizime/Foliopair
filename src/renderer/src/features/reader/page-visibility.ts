const margin = 800
// 每个滚动容器的屏外预绘最多约 16 MiB RGBA。可见页和当前选区不参与淘汰。
export const PREFETCH_PIXELS = 4 * 1024 * 1024

interface Page {
  fallback: boolean
  onChange: (near: boolean) => void
  pixels: number
  near?: boolean
}

function publish(page: Page, near: boolean): void {
  if (page.near === near) return
  page.near = near
  page.onChange(near)
}

function createGroup(root: HTMLElement) {
  const pages = new Map<Element, Page>()
  const nearby = new Map<Element, Page>()
  const isCollapsed = (): boolean => root.clientWidth <= 2 || root.clientHeight <= 2
  let collapsed = isCollapsed()

  // 只有进入 800px 观察区的少数页面需要排序；低分辨率下总量够用时也不读布局。
  function applyBudget(bounds?: DOMRect): void {
    if (collapsed || !nearby.size) return
    let total = 0
    for (const page of nearby.values()) total += page.pixels
    if (total <= PREFETCH_PIXELS) {
      for (const page of nearby.values()) publish(page, true)
      return
    }
    const frame = bounds ?? root.getBoundingClientRect()
    const selection = root.ownerDocument.getSelection()
    const focused = root.ownerDocument.activeElement
    const pending: { page: Page; distance: number }[] = []
    for (const [element, page] of nearby) {
      if (!element.isConnected) continue
      const rect = element.getBoundingClientRect()
      const distance = Math.max(0, frame.top - rect.bottom, rect.top - frame.bottom)
      if (distance === 0 || element.contains(focused) || selection?.containsNode(element, true)) {
        publish(page, true)
      } else {
        pending.push({ page, distance })
      }
    }
    let remaining = PREFETCH_PIXELS
    for (const { page } of pending.sort((a, b) => a.distance - b.distance)) {
      const render = page.pixels <= remaining
      if (render) remaining -= page.pixels
      publish(page, render)
    }
  }

  function track(element: Element, page: Page, intersecting: boolean): void {
    if (intersecting) {
      if (!nearby.has(element)) resize?.observe(element)
      nearby.set(element, page)
    } else {
      if (nearby.delete(element)) resize?.unobserve(element)
      publish(page, false)
    }
  }

  // 纯译文模式下原文栏可以缩到零宽。切换模式不一定会越过交叉阈值，
  // 因此在折叠和展开时同时更新进入、离开渲染区的页面。
  function refreshMode(): boolean {
    const next = isCollapsed()
    if (next === collapsed) return false
    collapsed = next
    observer.takeRecords()
    const bounds = collapsed ? null : root.getBoundingClientRect()
    for (const [element, page] of pages) {
      if (!bounds) {
        if (nearby.delete(element)) resize?.unobserve(element)
        publish(page, page.fallback)
        continue
      }
      const rect = element.getBoundingClientRect()
      track(element, page, rect.bottom >= bounds.top - margin && rect.top <= bounds.bottom + margin)
    }
    if (bounds) applyBudget(bounds)
    return true
  }

  const observer = new IntersectionObserver(entries => {
    if (refreshMode() || collapsed) return
    for (const entry of entries) {
      const page = pages.get(entry.target)
      if (page) track(entry.target, page, entry.isIntersecting)
    }
    applyBudget()
  }, { root, rootMargin: `${margin}px 0px` })
  // 同一页从预绘区滚入视口不一定触发交叉事件，滚动时也要立即重新分配预算。
  const refresh = (): void => { if (!refreshMode()) applyBudget() }
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh)
  resize?.observe(root)
  root.addEventListener('scroll', refresh, { passive: true })
  root.ownerDocument.addEventListener('selectionchange', refresh)

  let scheduled = false
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (nearby.size) refresh()
    })
  }

  return {
    pixels(element: HTMLElement, pixels: number) {
      const page = pages.get(element)
      if (!page || pixels === page.pixels) return
      page.pixels = pixels
      if (nearby.has(element)) schedule()
    },
    subscribe(element: HTMLElement, page: Page) {
      pages.set(element, page)
      observer.observe(element)
      refreshMode()
      if (collapsed) publish(page, page.fallback)
      return () => {
        if (pages.get(element) !== page) return
        pages.delete(element)
        observer.unobserve(element)
        if (nearby.delete(element)) {
          resize?.unobserve(element)
          schedule()
        }
        if (pages.size) return
        observer.disconnect()
        resize?.disconnect()
        root.removeEventListener('scroll', refresh)
        root.ownerDocument.removeEventListener('selectionchange', refresh)
        groups.delete(root)
      }
    }
  }
}

// 每个原文滚动容器各自持有一组观察器，分屏时互不影响。
const groups = new WeakMap<HTMLElement, ReturnType<typeof createGroup>>()

export function observePageVisibility(
  root: HTMLElement,
  element: HTMLElement,
  isFallbackActive: boolean,
  onChange: (near: boolean) => void
): () => void {
  let group = groups.get(root)
  if (!group) {
    group = createGroup(root)
    groups.set(root, group)
  }
  return group.subscribe(element, { fallback: isFallbackActive, onChange, pixels: 0 })
}

/** 缩放、DPI 或实际页尺寸变化时更新估算，不重新注册整本 PDF 的观察器。 */
export function setPagePixelCost(root: HTMLElement, element: HTMLElement, pixels: number): void {
  groups.get(root)?.pixels(element, pixels)
}
