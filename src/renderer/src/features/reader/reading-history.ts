import type { SplitPaneViewMode } from './split-panes'

export interface ReadingPosition {
  id: string
  page: number
  mode: SplitPaneViewMode
  scale: number
  fraction: number
  left: number
}

export type Travel = 'back' | 'forward'

function push(stack: ReadingPosition[], value: ReadingPosition) {
  const last = stack.at(-1)
  if (last?.id === value.id && last.page === value.page && last.mode === value.mode &&
    last.scale === value.scale && Math.abs(last.fraction - value.fraction) < 0.001 && last.left === value.left) return
  stack.push(value)
  if (stack.length > 100) stack.shift()
}

/** 仅显式跳转时保存离开的位置。普通滚动不污染历史，也不将论文内容写入浏览器存储。 */
export class ReadingHistory {
  private readonly back: ReadingPosition[] = []
  private readonly forward: ReadingPosition[] = []

  can(direction: Travel) { return this[direction].length > 0 }

  remember(position: ReadingPosition) {
    push(this.back, position)
    this.forward.length = 0
  }

  travel(direction: Travel, current: ReadingPosition | null) {
    const target = this[direction].pop()
    if (target && current) push(direction === 'back' ? this.forward : this.back, current)
    return target
  }

  prune(available: ReadonlyMap<string, unknown>) {
    for (const stack of [this.back, this.forward]) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (!available.has(stack[i].id)) stack.splice(i, 1)
      }
    }
  }
}

export function restoreTranslatedScroll(position: ReadingPosition, id: () => string | null, root: () => HTMLElement | null) {
  if (position.mode !== 'translation') return
  requestAnimationFrame(() => {
    const scroll = root()
    const page = scroll?.querySelector<HTMLElement>(`.translation-page[data-page-number="${position.page}"]`)
    if (id() !== position.id || !scroll || !page) return
    const box = page.getBoundingClientRect()
    scroll.scrollTop += box.top + position.fraction * box.height - scroll.getBoundingClientRect().top - scroll.clientTop
    scroll.scrollLeft = position.left
  })
}
