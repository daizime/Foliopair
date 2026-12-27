import { useCallback, type RefObject, type Dispatch, type SetStateAction } from 'react'
import type { TranslatePageResult, TranslatedBlockRecord } from '../../../../shared/contracts'
import { canContinueAfterPageFailure, findReferencesHeadingBlockIndex, parseBatchPageRange, type FailedPages } from './batch-translation'
import { previewPages } from './auto-translate'
import { buildPageTranslationContext } from './translation-context'
import { formatTranslationErrorMessage, isCancelledTranslation, requestPageTranslation } from './translation-error'
import { buildPageTranslationInputs, isUsableTranslation, mergePageTranslationRecords } from './pane-translation-helpers'
import type { PageLayoutResult } from '../reader/layout-analysis'
import { createBackgroundPdf } from './background-pdf'
import type { useTranslationJobs } from './useTranslationJobs'
import type { TaskRun } from './task-scheduler'
import { nextTaskPage, type ReadingPage } from './task-queue'

type Cache = Map<number, Map<string, TranslatedBlockRecord>>
type JobControls = Pick<ReturnType<typeof useTranslationJobs>,
  'jobs' | 'setDocBatchQueue' | 'setDocTranslatingPage' | 'recordPageResult'>

interface Options extends JobControls {
  readingPageRef: RefObject<ReadingPage | null>
  selectedDocumentId: string | null
  totalPageCount: number
  selectedDocumentIdRef: RefObject<string | null>
  layoutsRef: RefObject<Map<number, PageLayoutResult>>
  translationsByPageRef: RefObject<Cache>
  analyzePageRef: RefObject<((page: number) => Promise<PageLayoutResult | null>) | null>
  handlePageLayout(page: number, layout: PageLayoutResult): void
  setTranslationsByPage: Dispatch<SetStateAction<Cache>>
  setTranslationError(message: string | null): void
  setBatchOptionsOpen(open: boolean): void
  handleTranslationCompleted(id: string, result: TranslatePageResult, options: { pageCountOverride?: number }): void
  handleTranslationErrorToast(message: string): void
  reportNotice(message: string): void
  reportError(message: string): void
}

interface BatchOptions {
  task?: TaskRun
  rangeText?: string
  skipReferences?: boolean
  retry?: FailedPages
  preview?: { layouts: Map<number, PageLayoutResult>; stillRequested(): boolean }
}

// 双栏预译沿用连续译的缓存、进度与计费汇总。用户主动发起的连续译允许切换文献后继续。
export function useBatchTranslation({
  selectedDocumentId, totalPageCount, selectedDocumentIdRef, readingPageRef, layoutsRef, translationsByPageRef,
  analyzePageRef, handlePageLayout, setTranslationsByPage, setTranslationError, setBatchOptionsOpen,
  handleTranslationCompleted, handleTranslationErrorToast, reportNotice, reportError,
  jobs, setDocBatchQueue, setDocTranslatingPage, recordPageResult
}: Options) {
  return useCallback(
    async (startPage: number, options?: BatchOptions): Promise<void> => {
      const task = options?.task
      const targetDocumentId = task?.documentId ?? selectedDocumentId
      const preview = options?.preview
      if (!targetDocumentId || (!task && totalPageCount <= 0)) return

      const retry = options?.retry
      const pagePlan = task?.pages ?? (retry
        ? Object.keys(retry).map(Number).filter(page => page >= 1 && page <= totalPageCount)
        : preview ? previewPages(startPage, totalPageCount)
          : parseBatchPageRange(options?.rangeText ?? '', totalPageCount, startPage))
      if (pagePlan.length === 0) {
        reportError(`页码范围无效，请输入 1-${totalPageCount} 之间的页码（如 1-5, 8）。`)
        return
      }

      const token = jobs.begin(targetDocumentId)
      if (!token) {
        task?.stop('该文献正在翻译，请稍后继续。')
        return
      }
      task?.bind(token)
      const clientRevision = jobs.revision
      const stopped = () => token.aborted || Boolean(preview && !preview.stillRequested())

      let failures = 0
      let firstError = ''
      const totalPages = pagePlan.length
      const nextPage = task ? nextTaskPage(targetDocumentId, pagePlan, task.skipReferences) : null
      if (!task || selectedDocumentIdRef.current === targetDocumentId) {
        setBatchOptionsOpen(false)
        setTranslationError(null)
      }
      setDocBatchQueue(targetDocumentId, {
        currentPage: pagePlan[0],
        completedPages: 0,
        totalPages
      })

      let batchTranslatedPages = 0
      let batchTranslatedBlocks = 0
      let batchPromptTokens = 0
      let batchCompletionTokens = 0
      let batchTotalTokens = 0
      let batchLatencyMs = 0
      let lastBatchResult: TranslatePageResult | null = null
      let skippedFromPage: number | null = null
      const background = createBackgroundPdf(targetDocumentId)
      const loopLayouts = new Map<number, PageLayoutResult>(
        selectedDocumentIdRef.current === targetDocumentId ? layoutsRef.current : []
      )
      const loopTranslations = new Map<number, Map<string, TranslatedBlockRecord>>(
        selectedDocumentIdRef.current === targetDocumentId ? translationsByPageRef.current : []
      )
      preview?.layouts.forEach((layout, page) => loopLayouts.set(page, layout))

      try {
        for (let idx = 0; idx < pagePlan.length; idx += 1) {
          if (stopped()) break
          if (task && idx > 0) await task.wait(token)
          if (stopped()) break
          const pageNumber = nextPage ? nextPage(readingPageRef.current) : pagePlan[idx]
          if (pageNumber === undefined) break
          const skipReferences = retry?.[pageNumber]?.skipReferences ?? task?.skipReferences ?? Boolean(options?.skipReferences)
          if (task) {
            task.begin(pageNumber)
            // 语境只用首页与前一页。长任务无需保留已经处理过的整本文献。
            for (const key of loopLayouts.keys()) {
              if (key !== 1 && key !== pageNumber - 1) loopLayouts.delete(key)
            }
            for (const key of loopTranslations.keys()) {
              if (key !== pageNumber - 1) loopTranslations.delete(key)
            }
          }
          setDocBatchQueue(targetDocumentId, {
            currentPage: pageNumber,
            completedPages: idx - failures,
            totalPages
          })

          let layout = preview?.layouts.get(pageNumber) ??
            (selectedDocumentIdRef.current === targetDocumentId ? layoutsRef.current.get(pageNumber) : undefined)
          if (!layout && selectedDocumentIdRef.current === targetDocumentId && analyzePageRef.current) {
            const analyzed = await analyzePageRef.current(pageNumber).catch(() => null)
            if (stopped()) break
            if (analyzed) {
              if (selectedDocumentIdRef.current === targetDocumentId) {
                handlePageLayout(pageNumber, analyzed)
              }
              layout = analyzed
            }
          }
          // 用户切换了当前阅读 PDF 时，在后台用独立 PDF.js 句柄提取剩余页，确保连续翻译不中断
          if (!layout) {
            layout = (await background.analyze(pageNumber)) ?? undefined
          }
          if (layout) loopLayouts.set(pageNumber, layout)
          if (stopped()) break

          let allBlocks = buildPageTranslationInputs(layout)
          if (skipReferences && pageNumber > 1 && allBlocks.length > 0) {
            const refHeadingIdx = findReferencesHeadingBlockIndex(
              allBlocks.map(b => ({ kind: b.kind, text: b.sourceText }))
            )
            if (refHeadingIdx >= 0) {
              if (!retry) skippedFromPage = pageNumber
              allBlocks = allBlocks.slice(0, refHeadingIdx)
            }
          }
          if (allBlocks.length === 0) {
            task?.settle(pageNumber, 'skipped', skippedFromPage !== null)
            if (skippedFromPage !== null) break
            if (retry) {
              failures++
              firstError ||= '未能提取可翻译的文字，已保留失败记录。'
            }
            continue
          }

          let pageMap =
            selectedDocumentIdRef.current === targetDocumentId ? translationsByPageRef.current.get(pageNumber) : undefined
          if (!task && (!pageMap || pageMap.size < allBlocks.length)) {
            const cachedRows = await window.paperflow
              .getPageTranslations(targetDocumentId, pageNumber)
              .catch(() => [] as TranslatedBlockRecord[])
            if (stopped()) break
            if (cachedRows.length > 0) {
              const merged = new Map(pageMap ?? [])
              for (const row of cachedRows) merged.set(row.blockId, row)
              pageMap = merged
              if (selectedDocumentIdRef.current === targetDocumentId) {
                setTranslationsByPage(prev => mergePageTranslationRecords(prev, pageNumber, cachedRows))
              }
            }
          }
          if (stopped()) break
          if (pageMap) loopTranslations.set(pageNumber, pageMap)

          // 任务可能跨引擎或词库版本。由主进程按签名和公式校验缓存，命中不发网络请求。
          const allCached = !task && !retry && allBlocks.every(block =>
            isUsableTranslation(pageMap?.get(block.blockId), block.sourceHash, block.sourceText)
          )
          let cacheHit = allCached
          if (!allCached) {
            setDocTranslatingPage(targetDocumentId, pageNumber)
            const context = buildPageTranslationContext(loopLayouts, pageNumber, loopTranslations)
            let result: TranslatePageResult
            try {
              result = await requestPageTranslation({
                documentId: targetDocumentId,
                clientRevision,
                pageNumber,
                blocks: allBlocks,
                force: false,
                ...(context ? { context } : {})
              })
            } catch (err) {
              const message = formatTranslationErrorMessage(err)
              if (stopped() || isCancelledTranslation(err)) return
              if (preview) throw err
              recordPageResult(targetDocumentId, pageNumber, { skipReferences, message })
              task?.settle(pageNumber, 'failed', skippedFromPage !== null, message)
              failures++
              firstError ||= message
              if (!canContinueAfterPageFailure(err)) {
                task?.stop(message, true)
                handleTranslationErrorToast(message)
                firstError = message
                break
              }
              if (skippedFromPage !== null) break
              continue
            }
            if (stopped()) break
            cacheHit = result.translatedCount === 0 && result.fromCacheCount === allBlocks.length
            const updatedPageMap = new Map(loopTranslations.get(pageNumber) ?? [])
            for (const row of result.items) updatedPageMap.set(row.blockId, row)
            loopTranslations.set(pageNumber, updatedPageMap)
            if (result.translatedCount > 0) {
              batchTranslatedPages += 1
              batchTranslatedBlocks += result.translatedCount
              batchPromptTokens += result.usage?.promptTokens ?? 0
              batchCompletionTokens += result.usage?.completionTokens ?? 0
              batchTotalTokens += result.usage?.totalTokens ?? 0
              batchLatencyMs += result.latencyMs ?? 0
              lastBatchResult = result
            }
            if (selectedDocumentIdRef.current === targetDocumentId) {
              setTranslationsByPage(prev => mergePageTranslationRecords(prev, pageNumber, result.items))
            }
          }

          if (!preview) recordPageResult(targetDocumentId, pageNumber, null)
          task?.settle(pageNumber, cacheHit ? 'cached' : 'done', skippedFromPage !== null)
          if (skippedFromPage !== null) {
            break
          }
        }
        if (stopped()) return
        if (lastBatchResult && batchTranslatedPages > 0) {
          const aggregated: TranslatePageResult = {
            ...lastBatchResult,
            translatedCount: batchTranslatedBlocks,
            latencyMs: batchLatencyMs,
            ...(batchTotalTokens > 0
              ? {
                  usage: {
                    promptTokens: batchPromptTokens,
                    completionTokens: batchCompletionTokens,
                    totalTokens: batchTotalTokens
                  }
                }
              : {})
          }
          void handleTranslationCompleted(targetDocumentId, aggregated, {
            pageCountOverride: batchTranslatedPages > 1 ? batchTranslatedPages : undefined
          })
        }
        if (failures && selectedDocumentIdRef.current === targetDocumentId) {
          setTranslationError(`${failures} 页翻译失败，可在「连续译」菜单重试。\n${firstError}`)
        } else if (retry && !failures && selectedDocumentIdRef.current === targetDocumentId) {
          reportNotice('失败页已重新处理。')
        } else if (!failures && skippedFromPage !== null) {
          reportNotice(`连续翻译已完成（已自动跳过自第 ${skippedFromPage} 页起的参考文献页）。`)
        }
      } catch (err: unknown) {
        if (stopped() || isCancelledTranslation(err)) return
        const message = formatTranslationErrorMessage(err)
        task?.stop(message)
        handleTranslationErrorToast(message)
        if (selectedDocumentIdRef.current === targetDocumentId) {
          setTranslationError(message)
        }
      } finally {
        await background.destroy()
        if (jobs.finish(targetDocumentId, token)) {
          setDocBatchQueue(targetDocumentId, null)
          setDocTranslatingPage(targetDocumentId, null)
        }
      }
    },
    [
      selectedDocumentId, totalPageCount, selectedDocumentIdRef, readingPageRef, layoutsRef, translationsByPageRef,
      analyzePageRef, handlePageLayout, setTranslationsByPage, setTranslationError, setBatchOptionsOpen,
      handleTranslationCompleted, handleTranslationErrorToast, reportNotice, reportError,
      jobs, setDocBatchQueue, setDocTranslatingPage, recordPageResult
    ]
  )
}
