import type { AiChatScope } from '../../../../shared/contracts'

export function selectContextPanes<T extends { pane: { id: string } }>(
  panes: readonly T[],
  activeId: string | null,
  scope: AiChatScope
): readonly T[] {
  if (scope === 'free' || !panes.length) return []
  if (scope === 'all-open') return panes
  return [panes.find(item => item.pane.id === activeId) ?? panes[0]]
}
