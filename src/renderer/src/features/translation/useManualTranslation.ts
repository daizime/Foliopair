import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { TranslatedBlockRecord } from '../../../../shared/contracts'
import type { PageLayoutResult } from '../reader/layout-analysis'
import {
  buildPageTranslationInputs, buildSingleBlockTranslationInput, mergePageTranslationRecords
} from './pane-translation-helpers'
import { buildPageTranslationContext } from './translation-context'
import type { TranslationActions } from './translation-jobs'

type Cache = Map<number, Map<string, TranslatedBlockRecord>>
const EMPTY_KEYS = new Set<string>()

interface ManualOptions {
  actions: TranslationActions
  documentId: string | null
  documentIdRef: RefObject<string | null>
  layoutsRef: RefObject<Map<number, PageLayoutResult>>
  translationsByPageRef: RefObject<Cache>
  setTranslationsByPage: Dispatch<SetStateAction<Cache>>
  setTranslationError(message: string | null): void
  loadPageCache(id: string, page: number): Promise<void>
}

// 任务属于文献，视口只消费当前正在展示的那一份结果。
export function useManualTranslation({
  actions, documentId, documentIdRef, layoutsRef, translationsByPageRef, setTranslationsByPage,
  setTranslationError, loadPageCache
}: ManualOptions) {
  const retranslatingBlockKeys = (documentId && actions.pendingBlocks[documentId]) || EMPTY_KEYS

  const run = useCallback(async (pageNumber: number, force: boolean, blockKey?: string) => {
    if (!documentId || documentIdRef.current !== documentId) return
    const layout = layoutsRef.current.get(pageNumber)
    const block = blockKey === undefined ? null : buildSingleBlockTranslationInput(layout, blockKey)
    if (blockKey !== undefined && !block) return
    const blocks = block ? [block] : buildPageTranslationInputs(layout)
    if (!blocks.length) return
    const context = buildPageTranslationContext(layoutsRef.current, pageNumber, translationsByPageRef.current, blockKey)
    setTranslationError(null)
    const settingsSignal = actions.jobs.settingsSignal
    const outcome = await actions.run({ documentId, pageNumber, blocks, force, ...(context ? { context } : {}) }, blockKey)
    if (settingsSignal.aborted || documentIdRef.current !== documentId || outcome.status === 'busy') return
    if (outcome.status === 'completed') {
      setTranslationsByPage(prev => mergePageTranslationRecords(prev, pageNumber, outcome.result.items))
    } else if (outcome.status === 'failed') {
      if (!blockKey) void loadPageCache(documentId, pageNumber)
      setTranslationError(outcome.message)
    }
  }, [actions, documentId, documentIdRef, layoutsRef, translationsByPageRef, setTranslationsByPage, setTranslationError, loadPageCache])

  const handleTranslatePage = useCallback((page: number, force = false) => run(page, force), [run])
  const handleRetranslateBlock = useCallback((page: number, blockKey: string) => run(page, true, blockKey), [run])
  return { handleTranslatePage, handleRetranslateBlock, retranslatingBlockKeys }
}
