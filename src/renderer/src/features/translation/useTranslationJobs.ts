import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DocumentRecord, TranslatePageResult } from '../../../../shared/contracts'
import type { BatchQueueProgress } from './TranslationPanel'
import { updateFailedPages, type FailedDocuments, type BatchPageFailure } from './batch-translation'
import { TranslationJobs, type TranslationActions } from './translation-jobs'
import { requestPageTranslation } from './translation-error'

function removeKey<T>(values: Record<string, T>, id: string): Record<string, T> {
  if (!(id in values)) return values
  const next = { ...values }
  delete next[id]
  return next
}

export function useTranslationJobs(
  documents: readonly DocumentRecord[] | null,
  onCompleted: (id: string, result: TranslatePageResult) => void,
  onError: (msg: string) => void
) {
  const [jobs] = useState(() => new TranslationJobs())
  const [pendingBlocks, setPendingBlocks] = useState<Record<string, Set<string>>>({})
  const [translatingPagesByDocId, setTranslatingPagesByDocId] = useState<Record<string, number>>({})
  const [batchQueuesByDocId, setBatchQueuesByDocId] = useState<Record<string, BatchQueueProgress>>({})
  const [failedByDocument, setFailedByDocument] = useState<FailedDocuments>({})
  const recordPageResult = useCallback((id: string, page: number, failure: BatchPageFailure | null) => {
    setFailedByDocument(prev => updateFailedPages(prev, id, page, failure))
  }, [])

  const setDocTranslatingPage = useCallback((id: string, page: number | null) => {
    setTranslatingPagesByDocId(prev => page === null ? removeKey(prev, id) : { ...prev, [id]: page })
  }, [])
  const setDocBatchQueue = useCallback((id: string, queue: BatchQueueProgress | null) => {
    setBatchQueuesByDocId(prev => queue === null ? removeKey(prev, id) : { ...prev, [id]: queue })
  }, [])
  const setBlockPending = useCallback((id: string, key: string, pending: boolean) => {
    setPendingBlocks(prev => {
      const blocks = new Set(prev[id])
      if (pending) blocks.add(key)
      else blocks.delete(key)
      return blocks.size ? { ...prev, [id]: blocks } : removeKey(prev, id)
    })
  }, [])

  const stop = useCallback((id: string) => {
    jobs.cancel(id)
    setDocTranslatingPage(id, null)
    setDocBatchQueue(id, null)
    setPendingBlocks(prev => removeKey(prev, id))
  }, [jobs, setDocTranslatingPage, setDocBatchQueue])

  const cancel = useCallback((id: string) => {
    stop(id)
    void window.paperflow.cancelTranslation(id).catch(() => {})
  }, [stop])

  const forget = useCallback((id: string) => {
    stop(id)
    setFailedByDocument(prev => removeKey(prev, id))
  }, [stop])

  const resetTranslationJobs = useCallback(() => {
    jobs.resetSettings()
    setTranslatingPagesByDocId({})
    setBatchQueuesByDocId({})
    setPendingBlocks({})
    setFailedByDocument({})
  }, [jobs])

  useEffect(() => {
    if (!documents) return
    const ids = new Set(documents.map(doc => doc.id))
    for (const id of jobs.documentIds) if (!ids.has(id)) cancel(id)
    setFailedByDocument(prev => Object.keys(prev).every(id => ids.has(id))
      ? prev : Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))))
  }, [documents, jobs, cancel])

  const actions = useMemo<TranslationActions>(() => ({
    jobs, cancel, pendingBlocks,
    async run(input, blockKey) {
      const settingsSignal = jobs.settingsSignal
      const outcome = await jobs.runManual(
        input, blockKey, requestPageTranslation, setDocTranslatingPage, setBlockPending
      )
      if (settingsSignal.aborted) return { status: 'cancelled' }
      const { documentId, pageNumber, force } = input
      if (outcome.status === 'completed') {
        if (blockKey === undefined) recordPageResult(documentId, pageNumber, null)
        onCompleted(documentId, outcome.result)
      } else if (outcome.status === 'failed') {
        if (blockKey === undefined && !force) {
          recordPageResult(documentId, pageNumber, { message: outcome.message, skipReferences: false })
        }
        onError(outcome.message)
      }
      return outcome
    }
  }), [jobs, cancel, pendingBlocks, recordPageResult, setDocTranslatingPage, setBlockPending, onCompleted, onError])

  return {
    jobs, actions, forget, resetTranslationJobs, translatingPagesByDocId, batchQueuesByDocId, failedByDocument,
    setDocTranslatingPage, setDocBatchQueue, recordPageResult
  }
}
