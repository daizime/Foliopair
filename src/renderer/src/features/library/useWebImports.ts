import { useCallback, useEffect, useRef, useState } from 'react'
import type { EmbeddedWebTabState } from '../../../../shared/contracts'
import {
  derivePendingItemTitle,
  findMatchingPendingWebImport,
  loadPersistedPendingWebImports,
  savePersistedPendingWebImports,
  type PendingWebImportItem
} from './pending-web-imports'
import type { WebPdfOpenOutcome } from './WebPdfModal'
import { extractAcademicUrlFromText } from './web-url-detect'
import type { useLibrary } from './useLibrary'

// 文献标签页需要在网页导入逻辑初始化前取得关闭操作，避免与打开文献的回调相互依赖。
export function useWebTabs() {
  const [webTabs, setWebTabs] = useState<EmbeddedWebTabState[]>([])
  const [activeWebTabId, setActiveWebTabId] = useState<string | null>(null)
  const [pendingWebImports, setPendingWebImports] = useState<PendingWebImportItem[]>(() =>
    loadPersistedPendingWebImports(typeof localStorage !== 'undefined' ? localStorage : null)
  )
  const pendingWebImportsRef = useRef(pendingWebImports)
  pendingWebImportsRef.current = pendingWebImports
  const webTabsRef = useRef(webTabs)
  webTabsRef.current = webTabs

  useEffect(() => {
    savePersistedPendingWebImports(
      typeof localStorage !== 'undefined' ? localStorage : null,
      pendingWebImports
    )
  }, [pendingWebImports])

  const leaveWebTab = useCallback(() => setActiveWebTabId(null), [])
  const closeWebTabs = useCallback(() => {
    for (const tab of webTabsRef.current) {
      void window.paperflow.closeWebTab(tab.id).catch(() => {})
    }
    setWebTabs([])
    setActiveWebTabId(null)
    setPendingWebImports(prev =>
      prev.map(item =>
        item.status === 'verifying' ? { ...item, status: 'needs-auth', webTabId: undefined } : item
      )
    )
  }, [])

  return {
    webTabs, webTabsRef, setWebTabs, activeWebTabId, setActiveWebTabId, leaveWebTab, closeWebTabs,
    pendingWebImports, pendingWebImportsRef, setPendingWebImports
  }
}

interface WebImportOptions {
  tabs: ReturnType<typeof useWebTabs>
  library: Pick<ReturnType<typeof useLibrary>,
    'loading' | 'loadError' | 'reportNotice' | 'reportError' | 'upsertDocumentRecord' | 'refresh'>
  handleOpenDocument(id: string): void
  targetImportFolderId: string | null
  pasteBlocked: boolean
  isEditableTarget(target: EventTarget | null): boolean
}

export function useWebImports({
  tabs, library, handleOpenDocument, targetImportFolderId, pasteBlocked, isEditableTarget
}: WebImportOptions) {
  const { pendingWebImportsRef, webTabsRef, setWebTabs, setActiveWebTabId, setPendingWebImports } = tabs
  const { loading: libraryLoading, loadError: libraryLoadError } = library
  const [webPdfModal, setWebPdfModal] = useState<{
    open: boolean
    initialUrl?: string
  }>({ open: false })
  const [recentlyImportedDocId, setRecentlyImportedDocId] = useState<string | null>(null)
  const [libraryNoticeAction, setLibraryNoticeAction] = useState<{ label: string; onClick(): void } | null>(null)
  const recentImportTimerRef = useRef<number | null>(null)

  const markRecentlyImported = useCallback((docId: string): void => {
    setRecentlyImportedDocId(docId)
    if (recentImportTimerRef.current !== null) {
      window.clearTimeout(recentImportTimerRef.current)
    }
    recentImportTimerRef.current = window.setTimeout(() => {
      recentImportTimerRef.current = null
      setRecentlyImportedDocId(curr => (curr === docId ? null : curr))
    }, 8000)
  }, [])

  useEffect(() => {
    return () => {
      if (recentImportTimerRef.current !== null) {
        window.clearTimeout(recentImportTimerRef.current)
      }
    }
  }, [])

  const handleCloseWebTab = useCallback((tabId: string): void => {
    void window.paperflow.closeWebTab(tabId).catch(() => {})
    setWebTabs(prev => {
      const next = prev.filter(item => item.id !== tabId)
      setActiveWebTabId(curr => (curr === tabId ? (next[next.length - 1]?.id ?? null) : curr))
      return next
    })
    setPendingWebImports(prev =>
      prev.map(item =>
        item.webTabId === tabId
          ? { ...item, status: 'needs-auth', webTabId: undefined }
          : item
      )
    )
  }, [setActiveWebTabId, setPendingWebImports, setWebTabs])

  const handleVerifyPendingImport = useCallback(
    async (pendingId: string): Promise<void> => {
      const target = pendingWebImportsRef.current.find(item => item.id === pendingId)
      if (!target) return
      if (target.webTabId && webTabsRef.current.some(tab => tab.id === target.webTabId)) {
        setActiveWebTabId(target.webTabId)
        return
      }
      try {
        const openedTab = await window.paperflow.openWebTab({
          url: target.landingUrl || target.url,
          title: target.title,
          temporary: false,
          ...(target.folderId !== undefined ? { folderId: target.folderId } : {}),
          ...(target.tags && target.tags.length > 0 ? { tags: target.tags } : {}),
          pendingItemId: target.id
        })
        setWebTabs(prev => {
          const exists = prev.some(tab => tab.id === openedTab.id)
          return exists ? prev.map(tab => (tab.id === openedTab.id ? openedTab : tab)) : [...prev, openedTab]
        })
        setActiveWebTabId(openedTab.id)
        setPendingWebImports(prev =>
          prev.map(item =>
            item.id === target.id
              ? { ...item, status: 'verifying', webTabId: openedTab.id }
              : item
          )
        )
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        const cleaned = message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
        setLibraryNoticeAction(null)
        library.reportError(cleaned || '无法在主窗口打开内嵌验证标签页。')
      }
    },
    [library, pendingWebImportsRef, webTabsRef, setActiveWebTabId, setPendingWebImports, setWebTabs]
  )

  const handleRemovePendingImport = useCallback(
    (pendingId: string): void => {
      const target = pendingWebImportsRef.current.find(item => item.id === pendingId)
      if (target?.webTabId) {
        handleCloseWebTab(target.webTabId)
      }
      setPendingWebImports(prev => prev.filter(item => item.id !== pendingId))
    },
    [handleCloseWebTab, pendingWebImportsRef, setPendingWebImports]
  )

  const openWebPdfWithAutoFallback = useCallback(
    async (input: {
      url: string
      title?: string
      temporary: boolean
      folderId?: string | null
      tags?: string[]
      meta?: string
      existingPendingId?: string
      onStatus?: (message: string) => void
    }): Promise<WebPdfOpenOutcome> => {
      const targetUrl = input.url.trim()
      if (!targetUrl) {
        return { ok: false, status: 'error', error: '请提供有效的网页链接、DOI 或 arXiv 编号。' }
      }
      const temporary = input.temporary
      const targetFolder = temporary ? null : (input.folderId === undefined ? targetImportFolderId : input.folderId)
      const derivedTitle = derivePendingItemTitle(input.title, targetUrl)

      let pendingId: string | null = null
      if (!temporary) {
        const matchedExisting =
          (input.existingPendingId
            ? pendingWebImportsRef.current.find(item => item.id === input.existingPendingId)
            : null) ??
          findMatchingPendingWebImport(pendingWebImportsRef.current, {
            url: targetUrl,
            title: input.title
          })
        pendingId = matchedExisting?.id ?? `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const downloadingItem: PendingWebImportItem = {
          id: pendingId,
          url: targetUrl,
          landingUrl: matchedExisting?.landingUrl,
          title: matchedExisting?.title || derivedTitle,
          meta: input.meta ?? matchedExisting?.meta,
          folderId: targetFolder,
          tags: input.tags ?? matchedExisting?.tags,
          status: 'downloading',
          createdAt: matchedExisting?.createdAt ?? Date.now()
        }
        setPendingWebImports(prev => [downloadingItem, ...prev.filter(item => item.id !== pendingId)])
      }

      try {
        input.onStatus?.(
          temporary
            ? '正在尝试开放获取与登录态直连…'
            : '正在后台静默下载并写入左侧文献库…'
        )
        const result = await window.paperflow.openWebPdf({
          url: targetUrl,
          ...(input.title ? { title: input.title } : {}),
          temporary,
          folderId: targetFolder,
          ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {})
        })

        if (result.status !== 'requires-web-login') {
          if (pendingId) {
            setPendingWebImports(prev => prev.filter(item => item.id !== pendingId))
          }
          library.upsertDocumentRecord(result.document)
          void library.refresh()
          const label = result.document.displayTitle || result.document.originalFilename
          if (temporary) {
            handleOpenDocument(result.document.id)
            setLibraryNoticeAction(null)
            library.reportNotice(`已在临时阅览打开：${label}`)
          } else {
            // 直接入库：后台落盘并在左侧栏高亮展示，绝不强行切走当前正在看的 PDF
            markRecentlyImported(result.document.id)
            const importedDocId = result.document.id
            setLibraryNoticeAction({
              label: '打开',
              onClick: () => handleOpenDocument(importedDocId)
            })
            library.reportNotice(
              result.status === 'existing'
                ? `该 PDF 已在左侧文献库：${label}`
                : `已直接入库到左侧文献库：${label}`
            )
          }
          return {
            ok: true,
            status: result.status,
            document: result.document,
            viaAuthWindow: false
          }
        }

        const landingUrl = result.landingUrl || targetUrl
        const resolvedTitle = result.suggestedTitle || derivedTitle

        if (!temporary && pendingId) {
          // 方案一：直接入库遇到 403/登录墙时不弹窗打断当前阅读，在左侧栏保留「待验证获取」条目
          const queuedId = pendingId
          setPendingWebImports(prev =>
            prev.map(item =>
              item.id === queuedId
                ? {
                    ...item,
                    landingUrl,
                    title: resolvedTitle,
                    status: 'needs-auth',
                    reason: result.reason
                  }
                : item
            )
          )
          setLibraryNoticeAction({
            label: '去验证',
            onClick: () => {
              void handleVerifyPendingImport(queuedId)
            }
          })
          library.reportNotice(`遇登录墙或 403，已加入左侧「待验证获取」：${resolvedTitle}`)
          return {
            ok: true,
            status: 'queued-auth',
            viaAuthWindow: true,
            pendingId: queuedId
          }
        }

        // 临时阅览遇到 403/登录墙：直接在主窗口内嵌打开网页验证标签页（零独立系统弹窗）
        const transitionMsg = `直连受限（${result.reason}），已在主窗口内嵌标签页打开验证…`
        input.onStatus?.(transitionMsg)
        const openedTab = await window.paperflow.openWebTab({
          url: landingUrl,
          title: resolvedTitle,
          temporary: true,
          ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {})
        })
        setWebTabs(prev => {
          const exists = prev.some(tab => tab.id === openedTab.id)
          return exists ? prev.map(tab => (tab.id === openedTab.id ? openedTab : tab)) : [...prev, openedTab]
        })
        setActiveWebTabId(openedTab.id)
        setLibraryNoticeAction(null)
        library.reportNotice('已在主窗口标签页打开内嵌验证，获取 PDF 后将自动切换为双栏阅读。')
        return {
          ok: true,
          status: 'web-tab-opened',
          viaAuthWindow: true
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        const cleaned = message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim()
        const finalError = cleaned || '网页 PDF 加载失败，请检查链接。'
        if (pendingId) {
          if (input.existingPendingId) {
            setPendingWebImports(prev =>
              prev.map(item =>
                item.id === pendingId ? { ...item, status: 'error', reason: finalError } : item
              )
            )
          } else {
            setPendingWebImports(prev => prev.filter(item => item.id !== pendingId))
          }
        }
        setLibraryNoticeAction(null)
        library.reportError(finalError)
        return { ok: false, status: 'error', error: finalError }
      }
    },
    [handleOpenDocument, handleVerifyPendingImport, library, markRecentlyImported, targetImportFolderId,
      pendingWebImportsRef, setActiveWebTabId, setPendingWebImports, setWebTabs]
  )

  const handleRetryPendingImport = useCallback(
    (pendingId: string): void => {
      const target = pendingWebImportsRef.current.find(item => item.id === pendingId)
      if (!target) return
      void openWebPdfWithAutoFallback({
        url: target.url,
        title: target.title,
        temporary: false,
        folderId: target.folderId,
        tags: target.tags,
        meta: target.meta,
        existingPendingId: target.id
      })
    },
    [openWebPdfWithAutoFallback, pendingWebImportsRef]
  )

  useEffect(() => {
    return window.paperflow.onWebTabEvent(event => {
      if (event.type === 'state') {
        setWebTabs(prev => {
          const exists = prev.some(tab => tab.id === event.tab.id)
          return exists ? prev.map(tab => (tab.id === event.tab.id ? event.tab : tab)) : [...prev, event.tab]
        })
        return
      }
      if (event.type === 'captured') {
        setWebTabs(prev => prev.filter(tab => tab.id !== event.tabId))
        setActiveWebTabId(curr => (curr === event.tabId ? null : curr))
        setPendingWebImports(prev =>
          prev.filter(
            item =>
              item.id !== event.pendingItemId && item.webTabId !== event.tabId
          )
        )
        library.upsertDocumentRecord(event.document)
        void library.refresh()
        const label = event.document.displayTitle || event.document.originalFilename
        if (event.temporary) {
          handleOpenDocument(event.document.id)
          setLibraryNoticeAction(null)
          library.reportNotice(`已通过内嵌网页打开临时阅览：${label}`)
        } else {
          markRecentlyImported(event.document.id)
          const capturedId = event.document.id
          setLibraryNoticeAction({
            label: '打开',
            onClick: () => handleOpenDocument(capturedId)
          })
          library.reportNotice(`已验证并直接入库到左侧文献库：${label}`)
        }
        return
      }
      if (event.type === 'closed') {
        setWebTabs(prev => {
          const next = prev.filter(tab => tab.id !== event.tabId)
          setActiveWebTabId(curr => (curr === event.tabId ? (next[next.length - 1]?.id ?? null) : curr))
          return next
        })
        if (event.reason !== 'captured') {
          setPendingWebImports(prev =>
            prev.map(item =>
              item.webTabId === event.tabId
                ? { ...item, status: 'needs-auth', webTabId: undefined }
                : item
            )
          )
        }
      }
    })
  }, [handleOpenDocument, library, markRecentlyImported, setWebTabs, setPendingWebImports, setActiveWebTabId])

  const openWebPdfRef = useRef(openWebPdfWithAutoFallback)
  openWebPdfRef.current = openWebPdfWithAutoFallback

  useEffect(() => {
    if (libraryLoading || libraryLoadError) return
    void window.paperflow
      .consumePendingProtocolOpen()
      .then(ev => {
        if (ev) {
          void openWebPdfRef.current({
            url: ev.url,
            title: ev.title,
            temporary: ev.temporary
          })
        }
      })
      .catch(() => {})
    return window.paperflow.onProtocolOpenUrl(ev => {
      void openWebPdfRef.current({
        url: ev.url,
        title: ev.title,
        temporary: ev.temporary
      })
    })
  }, [libraryLoading, libraryLoadError])

  useEffect(() => {
    const onGlobalPaste = (event: ClipboardEvent): void => {
      if (pasteBlocked || webPdfModal.open) return
      if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return
      const pasted = event.clipboardData?.getData('text/plain') ?? ''
      const detectedUrl = extractAcademicUrlFromText(pasted)
      if (!detectedUrl) return
      event.preventDefault()
      setWebPdfModal({ open: true, initialUrl: detectedUrl })
    }
    window.addEventListener('paste', onGlobalPaste)
    return () => window.removeEventListener('paste', onGlobalPaste)
  }, [pasteBlocked, webPdfModal.open, isEditableTarget])

  const clearImportNotice = (): void => setLibraryNoticeAction(null)
  const resetWebImports = (): void => {
    tabs.closeWebTabs()
    setPendingWebImports([])
    setRecentlyImportedDocId(null)
    clearImportNotice()
  }

  return {
    webPdfModal, setWebPdfModal, recentlyImportedDocId, libraryNoticeAction, clearImportNotice,
    resetWebImports, handleCloseWebTab, handleVerifyPendingImport, handleRemovePendingImport,
    handleRetryPendingImport, openWebPdfWithAutoFallback
  }
}
