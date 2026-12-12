import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'

const LIBRARY_WIDTH_STORAGE_KEY = 'paperflow:library-width'
export const DEFAULT_LIBRARY_WIDTH_PX = 252
export const MIN_LIBRARY_WIDTH_PX = 200
export const MAX_LIBRARY_WIDTH_PX = 420
function clampLibraryWidth(value: number): number {
  return Math.max(MIN_LIBRARY_WIDTH_PX, Math.min(MAX_LIBRARY_WIDTH_PX, Math.round(value)))
}

export function useLibraryWidth() {
  const [libraryWidthPx, setLibraryWidthPx] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem(LIBRARY_WIDTH_STORAGE_KEY))
      return Number.isFinite(raw) && raw > 0 ? clampLibraryWidth(raw) : DEFAULT_LIBRARY_WIDTH_PX
    } catch {
      return DEFAULT_LIBRARY_WIDTH_PX
    }
  })
  const libraryResizeDragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  useEffect(() => {
    try {
      localStorage.setItem(LIBRARY_WIDTH_STORAGE_KEY, String(libraryWidthPx))
    } catch {
      // 忽略存储配额限制
    }
  }, [libraryWidthPx])

  const handleLibraryResizerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.classList.add('is-dragging')
      libraryResizeDragRef.current = { startX: event.clientX, startWidth: libraryWidthPx }
    },
    [libraryWidthPx]
  )

  const handleLibraryResizerPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = libraryResizeDragRef.current
    if (!drag) return
    setLibraryWidthPx(clampLibraryWidth(drag.startWidth + (event.clientX - drag.startX)))
  }, [])

  const handleLibraryResizerPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!libraryResizeDragRef.current) return
    libraryResizeDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    event.currentTarget.classList.remove('is-dragging')
  }, [])

  return { libraryWidthPx, setLibraryWidthPx, handleLibraryResizerPointerDown, handleLibraryResizerPointerMove, handleLibraryResizerPointerUp }
}
