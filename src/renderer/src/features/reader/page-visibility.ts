const margin = 800

interface Page {
  fallback: boolean
  onChange: (near: boolean) => void
  near?: boolean
}

function publish(page: Page, near: boolean): void {
  if (page.near === near) return
  page.near = near
  page.onChange(near)
}

function createGroup(root: HTMLElement) {
  const pages = new Map<Element, Page>()
  const isCollapsed = (): boolean => root.clientWidth <= 2 || root.clientHeight <= 2
  let collapsed = isCollapsed()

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
        publish(page, page.fallback)
        continue
      }
      const rect = element.getBoundingClientRect()
      publish(page, rect.bottom >= bounds.top - margin && rect.top <= bounds.bottom + margin)
    }
    return true
  }

  const observer = new IntersectionObserver(entries => {
    if (refreshMode() || collapsed) return
    for (const entry of entries) {
      const page = pages.get(entry.target)
      if (page) publish(page, entry.isIntersecting)
    }
  }, { root, rootMargin: `${margin}px 0px` })
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refreshMode)
  resize?.observe(root)

  return {
    subscribe(element: HTMLElement, page: Page) {
      pages.set(element, page)
      observer.observe(element)
      refreshMode()
      if (collapsed) publish(page, page.fallback)
      return () => {
        if (pages.get(element) !== page) return
        pages.delete(element)
        observer.unobserve(element)
        if (pages.size) return
        observer.disconnect()
        resize?.disconnect()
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
  return group.subscribe(element, { fallback: isFallbackActive, onChange })
}
