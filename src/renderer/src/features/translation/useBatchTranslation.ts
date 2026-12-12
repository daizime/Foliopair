import type { RefObject, Dispatch, SetStateAction } from 'react'
import { useCallback } from 'react'
import type { TranslatePageResult, TranslatedBlockRecord } from '../../../../shared/contracts'
import { canContinueAfterPageFailure, findReferencesHeadingBlockIndex, parseBatchPageRange, type FailedPages } from './batch-translation'
import { buildPageTranslationContext } from './translation-context'
import { formatTranslationErrorMessage } from './translation-error'
import { buildPageTranslationInputs, isUsableTranslation, mergePageTranslationRecords } from './pane-translation-helpers'
import { type PageLayoutResult } from '../reader/layout-analysis'
import { createBackgroundPdf } from './background-pdf'
import type { useTranslationJobs } from './useTranslationJobs'

type Cache = Map<number, Map<string, TranslatedBlockRecord>>
type JobControls = Pick<ReturnType<typeof useTranslationJobs>,
  'jobs' | 'setDocBatchQueue' | 'setDocTranslatingPage' | 'recordPageResult'>

interface Options extends JobControls {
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
  rangeText?: string
  skipReferences?: boolean
  retry?: FailedPages
  preview?: { layouts: Map<number, PageLayoutResult>; stillRequested(): boolean }
}

// 双栏预译沿用连续译的缓存、进度与计费汇总。用户主动发起的连续译允许切换文献后继续。
export function useBatchTranslation({
  selectedDocumentId, totalPageCount, selectedDocumentIdRef, layoutsRef, translationsByPageRef,
  analyzePageRef, handlePageLayout, setTranslationsByPage, setTranslationError, setBatchOptionsOpen,
  handleTranslationCompleted, handleTranslationErrorToast, reportNotice, reportError,
  jobs, setDocBatchQueue, setDocTranslatingPage, recordPageResult
}: Options) {
  return useCallback(
    async (startPage: number, options?: BatchOptions): Promise<void> => {
      const targetDocumentId = selectedDocumentId
      const preview = options?.preview
      if (!targetDocumentId || totalPageCount <= 0) return

      const retry = options?.retry
      const pagePlan = retry
        ? Object.keys(retry).map(Number).filter(page => page >= 1 && page <= totalPageCount)
        : preview ? (totalPageCount >= 2 ? [1, 2] : [1])
          : parseBatchPageRange(options?.rangeText ?? '', totalPageCount, startPage)
      if (pagePlan.length === 0) {
        reportError(`页码范围无效，请输入 1-${totalPageCount} 之间的页码（如 1-5, 8）。`)
        return
      }

      const token = jobs.begin(targetDocumentId)
      if (!token) return
      const stopped = () => token.aborted || Boolean(preview && !preview.stillRequested())

      let failures = 0
      let firstError = ''
      const totalPages = pagePlan.length
      setBatchOptionsOpen(false)
      setTranslationError(null)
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
          const pageNumber = pagePlan[idx]
          const skipReferences = retry?.[pageNumber]?.skipReferences ?? Boolean(options?.skipReferences)
          if (stopped()) break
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
            if (skippedFromPage !== null) break
            if (retry) {
              failures++
              firstError ||= '未能提取可翻译的文字，已保留失败记录。'
            }
            continue
          }

          let pageMap =
            selectedDocumentIdRef.current === targetDocumentId ? translationsByPageRef.current.get(pageNumber) : undefined
          if (!pageMap || pageMap.size < allBlocks.length) {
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

          const allCached = allBlocks.every(block =>
            isUsableTranslation(pageMap?.get(block.blockId), block.sourceHash, block.sourceText)
          )
          if (!allCached) {
            setDocTranslatingPage(targetDocumentId, pageNumber)
            const context = buildPageTranslationContext(loopLayouts, pageNumber, loopTranslations)
            let result: TranslatePageResult
            try {
              result = await window.paperflow.translatePage({
                documentId: targetDocumentId,
                pageNumber,
                blocks: allBlocks,
                force: false,
                ...(context ? { context } : {})
              })
            } catch (err) {
              const message = formatTranslationErrorMessage(err)
              if (stopped() || /已取消/.test(message)) break
              if (preview) throw err
              recordPageResult(targetDocumentId, pageNumber, { skipReferences, message })
              failures++
              firstError ||= message
              if (!canContinueAfterPageFailure(message)) {
                handleTranslationErrorToast(message)
                firstError = message
                break
              }
              if (skippedFromPage !== null) break
              continue
            }
            if (stopped()) break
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
        if (stopped()) return
        const message = formatTranslationErrorMessage(err)
        if (!/已取消/.test(message)) {
          handleTranslationErrorToast(message)
        }
        if (selectedDocumentIdRef.current === targetDocumentId && !/已取消/.test(message)) {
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
      selectedDocumentId, totalPageCount, selectedDocumentIdRef, layoutsRef, translationsByPageRef,
      analyzePageRef, handlePageLayout, setTranslationsByPage, setTranslationError, setBatchOptionsOpen,
      handleTranslationCompleted, handleTranslationErrorToast, reportNotice, reportError,
      jobs, setDocBatchQueue, setDocTranslatingPage, recordPageResult
    ]
  )
}
