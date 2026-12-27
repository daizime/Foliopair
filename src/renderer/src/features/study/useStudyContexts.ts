import { useCallback, type RefObject } from 'react'
import type { AiChatContextDocument, AiChatScope, AnnotationRecord, DocumentRecord } from '../../../../shared/contracts'
import { formatPaneSlotLabel } from '../reader/split-panes'
import type { PaneStudyHandle } from '../reader/SplitPdfPane'
import { assembleSkillExcerpt, selectBalancedSkillPages, type SkillSamplingOptions } from './skill-context'
import { selectContextPanes } from './context-panes'

interface ContextSources {
  resolvedPanes: readonly { pane: { id: string }; document: DocumentRecord }[]
  effectiveActivePaneId: string | null
  mirrorState: { currentPage: number; pageCount: number }
  paneStudyHandlesRef: RefObject<Map<string, PaneStudyHandle>>
  extractPageTextRef: RefObject<((page: number) => Promise<string | null>) | null>
  annotationsByDocId: ReadonlyMap<string, AnnotationRecord[]>
}

/** 对话只取当前页，科研技能按采样方案读取多个页面。两者共享文献范围。 */
export function useStudyContexts({
  resolvedPanes, effectiveActivePaneId, mirrorState, paneStudyHandlesRef, extractPageTextRef, annotationsByDocId
}: ContextSources) {
  const collectChatContexts = useCallback(
    async (scope: AiChatScope): Promise<AiChatContextDocument[]> => {
      const targets = selectContextPanes(resolvedPanes, effectiveActivePaneId, scope)
      const out: AiChatContextDocument[] = []
      for (const item of targets) {
        const index = resolvedPanes.indexOf(item)
        const paneLabel =
          resolvedPanes.length >= 2 ? formatPaneSlotLabel(index, resolvedPanes.length) : undefined
        let pageNumber = mirrorState.currentPage
        let rawText: string | null = null
        if (index === 0) {
          pageNumber = mirrorState.currentPage
          rawText = extractPageTextRef.current ? await extractPageTextRef.current(pageNumber) : null
        } else {
          const reader = paneStudyHandlesRef.current.get(item.pane.id)
          if (reader) {
            pageNumber = reader.getPageNumber()
            rawText = await reader.extractCurrentPageText()
          }
        }
        const cleaned = rawText ? rawText.replace(/\s+/g, ' ').trim().slice(0, 2600) : undefined
        out.push({
          documentId: item.document.id,
          title: (item.document.displayTitle || item.document.originalFilename).slice(0, 200),
          ...(paneLabel ? { paneLabel } : {}),
          pageNumber,
          ...(cleaned ? { excerpt: cleaned } : {})
        })
      }
      return out
    },
    [resolvedPanes, effectiveActivePaneId, paneStudyHandlesRef, extractPageTextRef, mirrorState.currentPage]
  )

  const collectSkillContexts = useCallback(
    async (scope: AiChatScope, sampling?: SkillSamplingOptions): Promise<AiChatContextDocument[]> => {
      const targets = selectContextPanes(resolvedPanes, effectiveActivePaneId, scope)
      const out: AiChatContextDocument[] = []

      for (const item of targets) {
        const index = resolvedPanes.indexOf(item)
        const paneLabel =
          resolvedPanes.length >= 2 ? formatPaneSlotLabel(index, resolvedPanes.length) : undefined
        const reader = paneStudyHandlesRef.current.get(item.pane.id)
        const currentPage = index === 0 ? mirrorState.currentPage : (reader?.getPageNumber() ?? 1)
        const pageCount = Math.max(1, index === 0 ? mirrorState.pageCount : (reader?.getPageCount() ?? 1))
        const extractor = index === 0 ? extractPageTextRef.current : (reader ? reader.extractPageText : null)

        const candidatePages = selectBalancedSkillPages({
          pageCount,
          currentPage,
          mode: sampling?.mode,
          customRange: sampling?.customRange
        })

        const pageTexts: Array<{ pageNumber: number; text: string }> = []
        for (const p of candidatePages) {
          if (!extractor) break
          const rawText = await extractor(p).catch(() => null)
          if (rawText && rawText.trim()) {
            pageTexts.push({ pageNumber: p, text: rawText })
          }
        }

        const docAnnotations = annotationsByDocId.get(item.document.id) ?? []
        const { excerpt: fullExcerpt } = assembleSkillExcerpt({
          pageTexts,
          annotations: docAnnotations,
          maxChars: 15_600
        })

        out.push({
          documentId: item.document.id,
          title: (item.document.displayTitle || item.document.originalFilename).slice(0, 200),
          ...(paneLabel ? { paneLabel } : {}),
          pageNumber: currentPage,
          ...(fullExcerpt ? { excerpt: fullExcerpt } : {})
        })
      }
      return out
    },
    [resolvedPanes, effectiveActivePaneId, paneStudyHandlesRef, extractPageTextRef, mirrorState.currentPage, mirrorState.pageCount, annotationsByDocId]
  )

  return { collectChatContexts, collectSkillContexts }
}
