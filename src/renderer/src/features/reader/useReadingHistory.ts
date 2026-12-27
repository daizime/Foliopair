import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { AiMessageCitation, DocumentRecord } from '../../../../shared/contracts'
import type { PaneStudyHandle } from './SplitPdfPane'
import { ReadingHistory, type ReadingPosition, type Travel } from './reading-history'

type Destination = { id: string; page: number; position?: ReadingPosition; citation?: AiMessageCitation; quote?: string }

interface Options {
  documents: ReadonlyMap<string, DocumentRecord>
  activeId: string | null
  activeHandle(): PaneStudyHandle | null
  open(id: string, position?: ReadingPosition): void
  report(message: string): void
  blocked: boolean
}

function capture(handle: PaneStudyHandle | null): ReadingPosition | null {
  if (!handle?.getPageCount()) return null
  const page = handle.getPageNumber()
  const mode = handle.getViewMode()
  const { pdf, translation } = handle.getScrollElements()
  const root = mode === 'translation' ? translation : pdf
  const box = root?.querySelector<HTMLElement>(`[data-page-number="${page}"]`)?.getBoundingClientRect()
  return {
    id: handle.documentId, page, mode, scale: handle.getScale(), left: root?.scrollLeft ?? 0,
    fraction: root && box?.height ? (root.getBoundingClientRect().top + root.clientTop - box.top) / box.height : 0
  }
}

export function useReadingHistory(options: Options) {
  const latest = useRef(options)
  latest.current = options
  const [history] = useState(() => new ReadingHistory())
  const [, refresh] = useReducer(n => n + 1, 0)
  const [pending, setPending] = useState<Destination | null>(null)
  const ticket = useRef(0)
  const cancel = useCallback(() => {
    ticket.current++
    setPending(null)
  }, [])
  useEffect(() => {
    history.prune(options.documents)
    refresh()
  }, [history, options.documents])
  useEffect(() => {
    if (pending && (pending.id !== options.activeId || !options.documents.has(pending.id))) cancel()
  }, [pending, options.activeId, options.documents, cancel])

  const remember = useCallback(() => {
    cancel()
    const position = capture(latest.current.activeHandle())
    if (position) { history.remember(position); refresh() }
  }, [history, cancel])

  const open = useCallback((id: string) => {
    if (!latest.current.documents.has(id)) return
    if (id !== latest.current.activeId) remember()
    else cancel()
    latest.current.open(id)
  }, [remember, cancel])

  const jump = useCallback((target: Destination) => {
    const { documents, report, open } = latest.current
    const doc = documents.get(target.id)
    if (!doc) { report('引用的文献已不在库中，请检查回收站或重新导入。'); return }
    if (!Number.isInteger(target.page) || target.page < 1 || (doc.pageCount && target.page > doc.pageCount)) {
      report('目标页不在文献范围内，请核对来源。')
      return
    }
    if (!target.position) remember()
    else cancel()
    open(target.id, target.position)
    setPending(target)
  }, [remember, cancel])

  // 由已加载的 PDF 主动通知，避免跨文献时使用上一个 PDF 的句柄。
  const ready = useCallback((id: string) => {
    if (!pending || id !== pending.id) return
    const request = ticket.current
    const frame = requestAnimationFrame(() => {
      const { activeHandle, activeId, report } = latest.current
      const handle = activeHandle()
      if (request !== ticket.current || activeId !== id || handle?.documentId !== id) return
      setPending(null)
      if (pending.page > handle.getPageCount()) { report('目标页已不可用。'); return }
      if (pending.citation) {
        const cancelled = () => request !== ticket.current || latest.current.activeId !== id
        void handle.focusCitation(pending.citation, pending.quote, cancelled).catch(() => {
          if (!cancelled() && handle.documentId === id) {
            handle.navigateToPage(pending.page)
            report('已打开引用页，未能精确定位摘录。')
          }
        })
      } else if (pending.position) {
        handle.restorePosition(pending.position)
      } else handle.navigateToPage(pending.page)
    })
    return () => cancelAnimationFrame(frame)
  }, [pending])

  const travel = useCallback((direction: Travel) => {
    const { documents, activeHandle } = latest.current
    history.prune(documents)
    const position = history.travel(direction, capture(activeHandle()))
    if (position) jump({ id: position.id, page: position.page, position })
    refresh()
  }, [history, jump])

  useEffect(() => {
    const key = (e: KeyboardEvent | MouseEvent) => {
      if (latest.current.blocked || e.defaultPrevented || document.querySelector('dialog[open], [aria-modal="true"]') ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable="true"],[aria-modal="true"]'))) return
      let direction: Travel
      if (e instanceof KeyboardEvent) {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return
        direction = e.key === 'ArrowLeft' ? 'back' : 'forward'
      } else {
        if (e.button !== 3 && e.button !== 4) return
        direction = e.button === 3 ? 'back' : 'forward'
      }
      if (!history.can(direction)) return
      e.preventDefault()
      e.stopPropagation()
      travel(direction)
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('mouseup', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('mouseup', key, true)
    }
  }, [travel, history])
  return { ready, jump, remember, open, travel, back: history.can('back'), forward: history.can('forward') }
}
