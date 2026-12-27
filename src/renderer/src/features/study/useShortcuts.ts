import { useCallback, useMemo, useState } from 'react'
import {
  findShortcutConflict, loadStoredShortcuts, mergeShortcuts, resetShortcut, saveStoredShortcuts,
  type ShortcutActionId, type ShortcutOverrides
} from './shortcuts'

export function useShortcuts() {
  const [shortcutOverrides, setShortcutOverrides] = useState<ShortcutOverrides>(() =>
    loadStoredShortcuts(typeof localStorage !== 'undefined' ? localStorage : null)
  )
  const shortcuts = useMemo(() => mergeShortcuts(shortcutOverrides), [shortcutOverrides])
  const handleUpdateShortcut = useCallback((actionId: ShortcutActionId, combo: string): void => {
    setShortcutOverrides(prev => {
      if (findShortcutConflict(mergeShortcuts(prev), actionId, combo)) return prev
      const next: ShortcutOverrides = { ...prev, [actionId]: combo }
      saveStoredShortcuts(typeof localStorage !== 'undefined' ? localStorage : null, next)
      return next
    })
  }, [])
  const handleSwapShortcuts = useCallback(
    (actionA: ShortcutActionId, actionB: ShortcutActionId): void => {
      setShortcutOverrides(prev => {
        const currentMap = mergeShortcuts(prev)
        const next: ShortcutOverrides = {
          ...prev,
          [actionA]: currentMap[actionB],
          [actionB]: currentMap[actionA]
        }
        saveStoredShortcuts(typeof localStorage !== 'undefined' ? localStorage : null, next)
        return next
      })
    },
    []
  )
  const handleResetShortcut = useCallback((actionId: ShortcutActionId): void => {
    setShortcutOverrides(prev => {
      if (!(actionId in prev)) return prev
      const next = resetShortcut(prev, actionId)
      saveStoredShortcuts(typeof localStorage !== 'undefined' ? localStorage : null, next)
      return next
    })
  }, [])
  const handleResetAllShortcuts = useCallback((): void => {
    setShortcutOverrides({})
    saveStoredShortcuts(typeof localStorage !== 'undefined' ? localStorage : null, {})
  }, [])
  return { shortcuts, handleUpdateShortcut, handleSwapShortcuts, handleResetShortcut, handleResetAllShortcuts }
}
