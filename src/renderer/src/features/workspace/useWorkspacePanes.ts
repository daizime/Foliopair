import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { DocumentRecord } from '../../../../shared/contracts'
import { computeDropZone, createSplitPaneId, DOC_DRAG_MIME, dropDocumentIntoPanes, dropPaneOntoPane, getActiveWorkspaceDrag, getPaneViewMode, normalizePaneWeights, PANE_DRAG_MIME, setActiveWorkspaceDrag, setSplitPaneViewMode, type SplitDropZone, type SplitPane, type SplitPaneViewMode } from '../reader/split-panes'
import { type ReaderViewMode } from './WorkspaceTabsBar'
import type { useLibrary } from '../library/useLibrary'
import { readTabIds, readSplitPanes, OPEN_TABS_STORAGE_KEY, SPLIT_PANES_STORAGE_KEY } from './workspace-storage'

export const PRIMARY_PANE_ID = 'pane-primary'

function parseDraggedSplitSource(
  dataTransfer: DataTransfer | null
): { kind: 'pane'; paneId: string; documentId: string } | { kind: 'doc'; documentId: string } | null {
  if (dataTransfer) {
    const paneId = dataTransfer.getData(PANE_DRAG_MIME)
    const docId = dataTransfer.getData(DOC_DRAG_MIME)
    if (paneId) {
      return { kind: 'pane', paneId, documentId: docId }
    }
    if (docId) {
      return { kind: 'doc', documentId: docId }
    }
  }
  const active = getActiveWorkspaceDrag()
  if (active) return active
  if (dataTransfer) {
    const types = Array.from(dataTransfer.types ?? [])
    if (types.includes(PANE_DRAG_MIME)) return { kind: 'pane', paneId: '', documentId: '' }
    if (types.includes(DOC_DRAG_MIME)) return { kind: 'doc', documentId: '' }
  }
  return null
}
export function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false
  const types = Array.from(dataTransfer.types ?? [])
  return types.includes('Files') || dataTransfer.files.length > 0
}

interface WorkspaceOptions {
  library: ReturnType<typeof useLibrary>
  docById: ReadonlyMap<string, DocumentRecord>
  viewMode: ReaderViewMode
  persistDocViewMode(documentId: string, mode: ReaderViewMode): void
  beforeOpenDocument(): void
  leaveWebTab(): void
  closeWebTabs(): void
  resetOpenReaderOverlays(): void
}

export function useWorkspacePanes({
  library, docById, viewMode, persistDocViewMode, beforeOpenDocument, leaveWebTab, closeWebTabs, resetOpenReaderOverlays
}: WorkspaceOptions) {
  const selectedDocumentId = library.selected?.id ?? null
  const [openTabIds, setOpenTabIds] = useState(readTabIds)
  const [splitPanes, setSplitPanes] = useState(readSplitPanes)
  const [expandedPaneId, setExpandedPaneId] = useState<string | null>(null)
  const [stageOverflow, setStageOverflow] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const splitStageRef = useRef<HTMLDivElement | null>(null)
  const [activePaneId, setActivePaneId] = useState<string>(() => splitPanes[0]?.id ?? PRIMARY_PANE_ID)
  const [dragHover, setDragHover] = useState<{
    targetPaneId: string | 'translation'
    zone: SplitDropZone
    sourceKind: 'doc' | 'pane'
  } | null>(null)
  const [lastClosedDocumentId, setLastClosedDocumentId] = useState<string | null>(null)
  const [emptyStageVisitSeq, setEmptyStageVisitSeq] = useState(0)
  const paneResizeDragRef = useRef<{
    leftPaneId: string
    rightPaneId: string
    startX: number
    totalWidth: number
    startLeftWidth: number
    startTotalWeight: number
  } | null>(null)
  useEffect(() => {
    if (library.loading || library.loadError) return
    const validIds = new Set(library.allDocuments.map(doc => doc.id))
    setOpenTabIds(prev => {
      const filtered = prev.filter(id => validIds.has(id))
      const next =
        selectedDocumentId && validIds.has(selectedDocumentId) && !filtered.includes(selectedDocumentId)
          ? [...filtered, selectedDocumentId]
          : filtered
      if (next.length === prev.length && next.every((v, i) => v === prev[i])) return prev
      return next
    })
    setSplitPanes(prev => {
      const filtered = prev.filter(p => validIds.has(p.documentId))
      if (filtered.length >= 2) {
        if (filtered.length === prev.length && filtered.every((p, i) => p === prev[i])) return prev
        return filtered
      }
      if (selectedDocumentId && validIds.has(selectedDocumentId)) {
        if (filtered.length === 1 && filtered[0].documentId === selectedDocumentId) return prev.length === 1 ? prev : filtered
        return [{ id: filtered[0]?.id ?? PRIMARY_PANE_ID, documentId: selectedDocumentId, weight: 1 }]
      }
      return filtered.length === prev.length ? prev : filtered
    })
  }, [library.allDocuments, library.loading, library.loadError, selectedDocumentId])

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_TABS_STORAGE_KEY, JSON.stringify(openTabIds))
    } catch {
      // 忽略存储配额限制
    }
  }, [openTabIds])

  useEffect(() => {
    try {
      localStorage.setItem(SPLIT_PANES_STORAGE_KEY, JSON.stringify(splitPanes))
    } catch {
      // 忽略存储配额限制
    }
  }, [splitPanes])

  const openTabs = useMemo(() => {
    return openTabIds.map(id => docById.get(id)).filter((d): d is DocumentRecord => Boolean(d))
  }, [openTabIds, docById])

  const resolvedPanes = useMemo(() => {
    const valid = splitPanes
      .map(pane => {
        const doc = docById.get(pane.documentId)
        return doc ? { pane, document: doc } : null
      })
      .filter((item): item is { pane: SplitPane; document: DocumentRecord } => Boolean(item))
    if (valid.length === 0 && library.selected) {
      return [{ pane: { id: PRIMARY_PANE_ID, documentId: library.selected.id, weight: 1 }, document: library.selected }]
    }
    return valid
  }, [splitPanes, docById, library.selected])

  const primaryPane = resolvedPanes[0] ?? null
  const hasResolvedPanesRef = useRef(false)
  hasResolvedPanesRef.current = resolvedPanes.length > 0
  const primaryPaneId = primaryPane?.pane.id ?? PRIMARY_PANE_ID
  const isCompareMode = resolvedPanes.length >= 2
  const isCompareModeRef = useRef(isCompareMode)
  isCompareModeRef.current = isCompareMode
  const effectiveActivePaneId = resolvedPanes.some(item => item.pane.id === activePaneId)
    ? activePaneId
    : primaryPaneId
  const activePaneItem =
    resolvedPanes.find(item => item.pane.id === effectiveActivePaneId) ?? resolvedPanes[0] ?? null
  const activeDocument = activePaneItem?.document ?? library.selected ?? null
  const activeDocumentId = activeDocument?.id ?? null
  const activeDocumentIdRef = useRef<string | null>(activeDocumentId)
  activeDocumentIdRef.current = activeDocumentId
  const primaryPaneViewMode: SplitPaneViewMode = primaryPane ? getPaneViewMode(primaryPane.pane) : 'source'
  const effectivePrimaryViewMode: ReaderViewMode = isCompareMode ? primaryPaneViewMode : viewMode
  const handleChangePaneViewMode = useCallback((paneId: string, nextMode: SplitPaneViewMode): void => {
    setSplitPanes(prev => setSplitPaneViewMode(prev, paneId, nextMode))
  }, [])
  const effectiveExpandedPaneId =
    isCompareMode && expandedPaneId && resolvedPanes.some(r => r.pane.id === expandedPaneId) ? expandedPaneId : null

  useEffect(() => {
    if (!isCompareMode) {
      setStageOverflow(prev => (prev.left || prev.right ? { left: false, right: false } : prev))
      return
    }
    const el = splitStageRef.current
    if (!el) return
    const update = (): void => {
      const left = el.scrollLeft > 2
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
      setStageOverflow(prev => (prev.left === left && prev.right === right ? prev : { left, right }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null
    observer?.observe(el)
    for (const child of Array.from(el.children)) observer?.observe(child)
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [isCompareMode, resolvedPanes.length, effectiveExpandedPaneId, splitPanes])

  const syncPrimarySelected = useCallback(
    (nextPanes: readonly SplitPane[]): void => {
      const firstDocId = nextPanes[0]?.documentId
      if (firstDocId && firstDocId !== selectedDocumentId) {
        library.select(firstDocId)
      }
    },
    [library, selectedDocumentId]
  )

  const handleOpenDocument = useCallback(
    (docId: string): void => {
      beforeOpenDocument()
      setOpenTabIds(prev => (prev.includes(docId) ? prev : [...prev, docId]))
      if (resolvedPanes.length >= 2) {
        const existingPane = resolvedPanes.find(item => item.document.id === docId)
        if (existingPane) {
          setActivePaneId(existingPane.pane.id)
          return
        }
        setSplitPanes(prev => {
          const base = prev.length > 0 ? prev : resolvedPanes.map(item => item.pane)
          return base.map(p => (p.id === effectiveActivePaneId ? { ...p, documentId: docId } : p))
        })
        if (effectiveActivePaneId === primaryPaneId) {
          library.select(docId)
        }
        return
      }
      setSplitPanes([{ id: primaryPaneId, documentId: docId, weight: 1 }])
      setActivePaneId(primaryPaneId)
      library.select(docId)
    },
    [resolvedPanes, effectiveActivePaneId, primaryPaneId, library, beforeOpenDocument]
  )

  const handleOpenInSplit = useCallback(
    (docId: string): void => {
      leaveWebTab()
      setOpenTabIds(prev => {
        const next = [...prev]
        if (library.selected && !next.includes(library.selected.id)) next.push(library.selected.id)
        if (!next.includes(docId)) next.push(docId)
        return next
      })
      if (!library.selected) {
        setSplitPanes([{ id: PRIMARY_PANE_ID, documentId: docId, weight: 1 }])
        setActivePaneId(PRIMARY_PANE_ID)
        library.select(docId)
        return
      }
      const existing = resolvedPanes.find(item => item.document.id === docId)
      if (existing && resolvedPanes.length >= 2) {
        setActivePaneId(existing.pane.id)
        return
      }
      const newId = createSplitPaneId()
      setSplitPanes(prev => {
        const base =
          prev.length > 0
            ? prev
            : [{ id: PRIMARY_PANE_ID, documentId: library.selected!.id, weight: 1 }]
        return [...normalizePaneWeights(base), { id: newId, documentId: docId, weight: 1 }]
      })
      setActivePaneId(newId)
    },
    [library, resolvedPanes, leaveWebTab]
  )

  const handleToggleCompareMode = useCallback((): void => {
    if (!library.selected) return
    if (resolvedPanes.length >= 2) {
      const keep =
        resolvedPanes.find(item => item.pane.id === effectiveActivePaneId) ?? resolvedPanes[0]
      if (keep.pane.viewMode === 'source' || keep.pane.viewMode === 'dual' || keep.pane.viewMode === 'translation') {
        persistDocViewMode(keep.document.id, keep.pane.viewMode)
      }
      setSplitPanes([{ id: PRIMARY_PANE_ID, documentId: keep.document.id, weight: 1 }])
      setActivePaneId(PRIMARY_PANE_ID)
      library.select(keep.document.id)
      return
    }
    const primaryId = library.selected.id
    const candidate =
      openTabs.find(t => t.id !== primaryId)?.id ??
      library.allDocuments.find(d => d.id !== primaryId)?.id ??
      primaryId
    setOpenTabIds(prev => {
      const next = prev.includes(primaryId) ? [...prev] : [...prev, primaryId]
      if (!next.includes(candidate)) next.push(candidate)
      return next
    })
    const newId = createSplitPaneId()
    setSplitPanes([
      { id: PRIMARY_PANE_ID, documentId: primaryId, weight: 1, viewMode },
      { id: newId, documentId: candidate, weight: 1 }
    ])
    setActivePaneId(newId)
  }, [library, resolvedPanes, effectiveActivePaneId, openTabs, persistDocViewMode, viewMode])

  const handleCloseTab = useCallback(
    (docId: string): void => {
      const remaining = openTabIds.filter(id => id !== docId)
      setOpenTabIds(remaining)
      const remainingPanes = resolvedPanes.map(r => r.pane).filter(p => p.documentId !== docId)
      if (remainingPanes.length > 0) {
        setSplitPanes(remainingPanes)
        if (!remainingPanes.some(p => p.id === activePaneId)) {
          setActivePaneId(remainingPanes[0].id)
        }
        if (remainingPanes[0].documentId !== library.selected?.id) {
          library.select(remainingPanes[0].documentId)
        }
      } else if (remaining.length > 0) {
        const nextDocId = remaining[remaining.length - 1]
        setSplitPanes([{ id: PRIMARY_PANE_ID, documentId: nextDocId, weight: 1 }])
        setActivePaneId(PRIMARY_PANE_ID)
        library.select(nextDocId)
      } else {
        setLastClosedDocumentId(docId)
        setExpandedPaneId(null)
        setEmptyStageVisitSeq(seq => seq + 1)
        setSplitPanes([])
        setActivePaneId(PRIMARY_PANE_ID)
        resetOpenReaderOverlays()
        library.clearSelection()
      }
    },
    [openTabIds, resolvedPanes, activePaneId, library, resetOpenReaderOverlays]
  )

  const handleCloseAllTabs = useCallback((): void => {
    const lastActiveId =
      activeDocumentIdRef.current ??
      openTabIds[openTabIds.length - 1] ??
      resolvedPanes[0]?.document.id ??
      null
    if (lastActiveId) {
      setLastClosedDocumentId(lastActiveId)
    }
    setEmptyStageVisitSeq(seq => seq + 1)
    setOpenTabIds([])
    setSplitPanes([])
    setActivePaneId(PRIMARY_PANE_ID)
    closeWebTabs()
    setExpandedPaneId(null)
    resetOpenReaderOverlays()
    library.clearSelection()
  }, [openTabIds, resolvedPanes, library, resetOpenReaderOverlays, closeWebTabs])

  const handlePaneResizerPointerDown = useCallback(
    (rightPaneId: string, event: ReactPointerEvent<HTMLDivElement>): void => {
      const rightEl = event.currentTarget.closest<HTMLElement>('.reader-panel')
      const leftEl = rightEl?.previousElementSibling as HTMLElement | null
      const leftPaneId = leftEl?.dataset.paneId
      if (!leftEl || !rightEl || !leftPaneId) return
      const leftWidth = leftEl.getBoundingClientRect().width
      const rightWidth = rightEl.getBoundingClientRect().width
      const totalWidth = leftWidth + rightWidth
      if (totalWidth <= 0) return
      const leftWeight = resolvedPanes.find(r => r.pane.id === leftPaneId)?.pane.weight ?? 1
      const rightWeight = resolvedPanes.find(r => r.pane.id === rightPaneId)?.pane.weight ?? 1
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.classList.add('is-dragging')
      paneResizeDragRef.current = {
        leftPaneId,
        rightPaneId,
        startX: event.clientX,
        totalWidth,
        startLeftWidth: leftWidth,
        startTotalWeight: leftWeight + rightWeight
      }
    },
    [resolvedPanes]
  )

  const handlePaneResizerPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = paneResizeDragRef.current
    if (!drag || drag.totalWidth <= 0) return
    const delta = event.clientX - drag.startX
    const ratio = Math.max(0.2, Math.min(0.8, (drag.startLeftWidth + delta) / drag.totalWidth))
    const leftWeight = Number((drag.startTotalWeight * ratio).toFixed(4))
    const rightWeight = Number((drag.startTotalWeight - leftWeight).toFixed(4))
    setSplitPanes(prev =>
      prev.map(p =>
        p.id === drag.leftPaneId
          ? { ...p, weight: leftWeight }
          : p.id === drag.rightPaneId
            ? { ...p, weight: rightWeight }
            : p
      )
    )
  }, [])

  const handlePaneResizerPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!paneResizeDragRef.current) return
    paneResizeDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    event.currentTarget.classList.remove('is-dragging')
  }, [])

  const handleResetPaneWeights = useCallback((): void => {
    setSplitPanes(prev => prev.map(p => ({ ...p, weight: 1 })))
  }, [])

  const handlePaneDragOver = useCallback((targetPaneId: string, event: DragEvent<HTMLElement>): void => {
    if (hasDraggedFiles(event.dataTransfer)) return
    const source = parseDraggedSplitSource(event.dataTransfer)
    if (!source) return
    if (source.kind === 'pane' && source.paneId === targetPaneId) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    const zone: SplitDropZone = hasResolvedPanesRef.current
      ? computeDropZone(event.clientX, event.currentTarget.getBoundingClientRect())
      : 'center'
    setDragHover(prev =>
      prev && prev.targetPaneId === targetPaneId && prev.zone === zone && prev.sourceKind === source.kind
        ? prev
        : { targetPaneId, zone, sourceKind: source.kind }
    )
  }, [])

  const handlePaneDragLeave = useCallback((targetPaneId: string, event: DragEvent<HTMLElement>): void => {
    const related = event.relatedTarget as Node | null
    if (related && event.currentTarget.contains(related)) return
    setDragHover(prev => (prev?.targetPaneId === targetPaneId ? null : prev))
  }, [])

  const handlePaneDrop = useCallback(
    (targetPaneId: string, event: DragEvent<HTMLElement>): void => {
      if (hasDraggedFiles(event.dataTransfer)) return
      const source = parseDraggedSplitSource(event.dataTransfer)
      setDragHover(null)
      setActiveWorkspaceDrag(null)
      if (!source) return
      event.preventDefault()
      event.stopPropagation()

      const basePanes =
        splitPanes.length > 0
          ? splitPanes
          : resolvedPanes.map(item => item.pane)

      if (basePanes.length === 0) {
        if (source.kind === 'doc' && source.documentId) {
          handleOpenDocument(source.documentId)
        }
        return
      }

      const zone = computeDropZone(event.clientX, event.currentTarget.getBoundingClientRect())

      if (source.kind === 'pane' && source.paneId) {
        const nextPanes = dropPaneOntoPane(basePanes, source.paneId, targetPaneId, zone)
        setSplitPanes(nextPanes)
        setActivePaneId(source.paneId)
        syncPrimarySelected(nextPanes)
        return
      }

      if (source.kind === 'doc' && source.documentId) {
        setOpenTabIds(prev => (prev.includes(source.documentId) ? prev : [...prev, source.documentId]))
        const newId = createSplitPaneId()
        const nextPanes = dropDocumentIntoPanes(basePanes, source.documentId, targetPaneId, zone, () => newId)
        setSplitPanes(nextPanes)
        setActivePaneId(zone === 'center' ? targetPaneId : newId)
        syncPrimarySelected(nextPanes)
      }
    },
    [splitPanes, resolvedPanes, syncPrimarySelected, handleOpenDocument]
  )

  const handleTranslationDragOver = useCallback((event: DragEvent<HTMLElement>): void => {
    if (hasDraggedFiles(event.dataTransfer)) return
    const source = parseDraggedSplitSource(event.dataTransfer)
    if (!source || source.kind !== 'doc') return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDragHover(prev =>
      prev && prev.targetPaneId === 'translation'
        ? prev
        : { targetPaneId: 'translation', zone: 'right', sourceKind: 'doc' }
    )
  }, [])

  const handleTranslationDragLeave = useCallback((event: DragEvent<HTMLElement>): void => {
    const related = event.relatedTarget as Node | null
    if (related && event.currentTarget.contains(related)) return
    setDragHover(prev => (prev?.targetPaneId === 'translation' ? null : prev))
  }, [])

  const handleTranslationDrop = useCallback(
    (event: DragEvent<HTMLElement>): void => {
      if (hasDraggedFiles(event.dataTransfer)) return
      const source = parseDraggedSplitSource(event.dataTransfer)
      setDragHover(null)
      setActiveWorkspaceDrag(null)
      if (!source || source.kind !== 'doc' || !source.documentId) return
      event.preventDefault()
      event.stopPropagation()
      setOpenTabIds(prev => {
        const next = [...prev]
        if (library.selected && !next.includes(library.selected.id)) next.push(library.selected.id)
        if (!next.includes(source.documentId)) next.push(source.documentId)
        return next
      })
      const newId = createSplitPaneId()
      const base =
        splitPanes.length > 0
          ? splitPanes
          : library.selected
            ? [{ id: PRIMARY_PANE_ID, documentId: library.selected.id, weight: 1 }]
            : []
      setSplitPanes([...normalizePaneWeights(base), { id: newId, documentId: source.documentId, weight: 1 }])
      setActivePaneId(newId)
    },
    [library.selected, splitPanes]
  )

  return {
    openTabs, openTabIds, setOpenTabIds, resolvedPanes, setSplitPanes,
    primaryPane, primaryPaneId, isCompareMode, isCompareModeRef,
    activePaneItem, activeDocument, activeDocumentId, activeDocumentIdRef, effectiveActivePaneId, setActivePaneId,
    primaryPaneViewMode, effectivePrimaryViewMode, effectiveExpandedPaneId, setExpandedPaneId,
    stageOverflow, splitStageRef, dragHover, setDragHover, syncPrimarySelected,
    lastClosedDocumentId, setLastClosedDocumentId, emptyStageVisitSeq,
    handleOpenDocument, handleOpenInSplit, handleToggleCompareMode, handleCloseTab, handleCloseAllTabs,
    handleChangePaneViewMode, handlePaneResizerPointerDown, handlePaneResizerPointerMove, handlePaneResizerPointerUp,
    handleResetPaneWeights, handlePaneDragOver, handlePaneDragLeave, handlePaneDrop,
    handleTranslationDragOver, handleTranslationDragLeave, handleTranslationDrop
  }
}
