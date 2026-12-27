import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DocumentRecord } from '../../../../shared/contracts'
import type { DocumentWrites } from './document-writes'
import { indexOriginalDocuments, initialProgress, type OriginalIndexProgress } from './original-index'

export interface OriginalIndexController extends OriginalIndexProgress {
  total: number
  running: boolean
  paused: boolean
  revision: number
  start(): void
  pause(): void
}

export function useOriginalIndex(
  documents: readonly DocumentRecord[],
  writes?: Pick<DocumentWrites, 'canIndex'>
): OriginalIndexController {
  const papers = useMemo(() => documents.filter(doc => !doc.isTemporary), [documents])
  const ids = useMemo(() => papers.map(doc => doc.id).sort().join(','), [papers])
  const latest = useRef(papers)
  const current = useRef<AbortController | null>(null)
  const queue = useRef(Promise.resolve())
  const [progress, setProgress] = useState(initialProgress)
  const [revision, setRevision] = useState(0)
  const [mode, setMode] = useState<'idle' | 'running' | 'paused'>('idle')

  const start = useCallback(() => {
    if (current.current || !latest.current.length) return
    const controller = new AbortController()
    current.current = controller
    setMode('running')
    const { signal } = controller
    // 快速暂停再继续时，等待上一份 PDF 的 worker 与未决 IPC 彻底释放。
    queue.current = queue.current.then(async () => {
      if (signal.aborted) return
      const { loadPdf } = await import('../reader/pdf-session')
      if (signal.aborted) return
      await indexOriginalDocuments(latest.current, {
        api: window.paperflow,
        load: loadPdf,
        canIndex: writes ? id => writes.canIndex(id) : undefined
      }, signal, next => {
        setProgress(next)
        setRevision(value => value + 1)
      })
      if (!signal.aborted) {
        current.current = null
        setMode('idle')
      }
    }).catch(() => {
      if (signal.aborted) return
      current.current = null
      setProgress({ ...initialProgress, failed: latest.current.length })
      setMode('paused')
    })
  }, [writes])

  const pause = useCallback(() => {
    if (!current.current) return
    current.current.abort()
    current.current = null
    setMode('paused')
  }, [])

  // 阅读页数、标题和列表排序改变时，不重启索引。实际增删时才作废旧队列。
  const previousIds = useRef(ids)
  useLayoutEffect(() => {
    latest.current = papers
    if (previousIds.current === ids) return
    previousIds.current = ids
    const running = Boolean(current.current)
    current.current?.abort()
    current.current = null
    setProgress(initialProgress)
    if (running && papers.length > 0) start()
    else setMode('idle')
  }, [ids, papers, start])

  useLayoutEffect(() => () => {
    current.current?.abort()
    current.current = null
  }, [])

  return {
    ...progress, total: papers.length, running: mode === 'running', paused: mode === 'paused',
    revision, start, pause
  }
}
