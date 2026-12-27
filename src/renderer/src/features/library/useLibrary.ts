import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DocumentWrites } from './document-writes'
import {
  formatPdfByteSize,
  hasControlCharacters,
  MAX_PDF_BYTES,
  type CreateFolderInput,
  type DocumentRecord,
  type ImportFolderResult,
  type ImportResult,
  type LibraryFolder,
  type PromoteTemporaryDocumentInput,
  type UpdateDocumentMetaInput,
  type UpdateFolderInput
} from '../../../../shared/contracts'

const LAST_DOCUMENT_KEY = 'paperflow:last-document'
const RECENT_DOCUMENTS_KEY = 'foliopair:recent-documents'

function loadRecentIds(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_DOCUMENTS_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** 分栏关闭会同时写回多个进度。优先采用用户实际聚焦的顺序，老版本再按数据库进度时间补齐。 */
export function recentDocumentIds(
  history: readonly string[], documents: readonly DocumentRecord[], progress: Record<string, number>
): string[] {
  const available = new Set(documents.filter(doc => !doc.isTemporary).map(doc => doc.id))
  return [...new Set([...history, ...Object.keys(progress)])].filter(id => available.has(id))
}
export const CLOSED_ALL_SENTINEL = '__none__'

/**
 * 根据当前选中 ID 与文献列表解析实际应展示的文献；
 * 若处于明确关闭全部文献的 `__none__` 哨兵状态，即使库非空也返回 `null` 以保持工作台空白。
 */
export function resolveSelectedLibraryDocument(
  selectedId: string | null,
  documents: readonly DocumentRecord[],
  temporaryDocuments: readonly DocumentRecord[]
): DocumentRecord | null {
  if (selectedId === CLOSED_ALL_SENTINEL) {
    return null
  }
  if (selectedId) {
    const matched =
      documents.find(item => item.id === selectedId) ??
      temporaryDocuments.find(item => item.id === selectedId)
    if (matched) {
      return matched
    }
  }
  return documents[0] ?? null
}

export interface ImportFailureDetail {
  filename: string
  reason: string
}

export function formatDocumentTitle(document: Pick<DocumentRecord, 'originalFilename' | 'displayTitle'>): string {
  const defaultTitle = document.originalFilename.replace(/\.pdf$/i, '') || document.originalFilename
  return document.displayTitle !== defaultTitle ? document.displayTitle : document.originalFilename
}

function cleanIpcError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : fallback
  const cleaned = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim()
  return cleaned || fallback
}

async function importSingleDroppedFile(file: File): Promise<{ result?: ImportResult; failure?: ImportFailureDetail }> {
  const rawName = (file.name ?? '').trim()
  const safeName = rawName || '未命名文件'
  if (!rawName || rawName.includes('/') || rawName.includes('\\') || hasControlCharacters(rawName)) {
    return { failure: { filename: safeName, reason: `「${safeName}」导入失败：文件名无效，仅支持单个本地 PDF 文件。` } }
  }
  if (!/\.pdf$/i.test(rawName) || rawName.length <= 4) {
    return { failure: { filename: safeName, reason: `「${safeName}」导入失败：仅支持扩展名为 .pdf 的文件（当前文件不是 PDF）。` } }
  }
  if (file.size === 0) {
    return { failure: { filename: safeName, reason: `「${safeName}」导入失败：PDF 文件为空（0 B）。` } }
  }
  if (file.size > MAX_PDF_BYTES) {
    return {
      failure: {
        filename: safeName,
        reason: `「${safeName}」超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(file.size)}）。`
      }
    }
  }
  try {
    const buffer = await file.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    if (bytes.byteLength === 0) {
      return { failure: { filename: safeName, reason: `「${safeName}」导入失败：PDF 文件为空（0 B）。` } }
    }
    if (bytes.byteLength > MAX_PDF_BYTES) {
      return {
        failure: {
          filename: safeName,
          reason: `「${safeName}」超出限制：单个 PDF 不能超过 100 MiB（当前 ${formatPdfByteSize(bytes.byteLength)}）。`
        }
      }
    }
    return { result: await window.paperflow.importPdfBytes({ originalFilename: safeName, bytes }) }
  } catch (err: unknown) {
    const reason = cleanIpcError(err, '导入失败，请重试。')
    return {
      failure: {
        filename: safeName,
        reason: reason.includes(safeName) ? reason : `「${safeName}」导入失败：${reason}`
      }
    }
  }
}

export function useLibrary(forgetIndex: (id: string) => void): {
  writes: DocumentWrites
  documents: DocumentRecord[]
  temporaryDocuments: DocumentRecord[]
  allDocuments: DocumentRecord[]
  folders: LibraryFolder[]
  readerProgress: Record<string, number>
  recentIds: string[]
  selected: DocumentRecord | null
  importing: boolean
  error: string | null
  errorDetails: ImportFailureDetail[]
  loading: boolean
  loadError: string | null
  notice: string | null
  select(id: string): void
  clearSelection(): void
  upsertDocumentRecord(doc: DocumentRecord): void
  importPdf(targetFolderId?: string | null): Promise<void>
  importFolder(parentFolderId?: string | null): Promise<ImportFolderResult | null>
  importDroppedFiles(files: FileList | File[], targetFolderId?: string | null): Promise<void>
  renameDocument(documentId: string, displayTitle: string): Promise<boolean>
  updateDocumentMeta(input: UpdateDocumentMetaInput): Promise<boolean>
  promoteTemporaryDocument(input: PromoteTemporaryDocumentInput): Promise<DocumentRecord | null>
  clearTemporaryDocuments(): Promise<number>
  createFolder(input: CreateFolderInput): Promise<LibraryFolder | null>
  updateFolder(input: UpdateFolderInput): Promise<LibraryFolder | null>
  deleteFolder(folderId: string): Promise<boolean>
  updateLocalProgress(documentId: string, pageNumber: number): void
  deleteDocument(documentId: string, temporaryOnly?: boolean): Promise<boolean>
  resetLibrary(): Promise<boolean>
  dismissErrors(): void
  dismissNotice(): void
  reportError(message: string): void
  reportNotice(message: string): void
  refresh(): Promise<void>
} {
  const [documents, setDocuments] = useState<DocumentRecord[]>([])
  const [temporaryDocuments, setTemporaryDocuments] = useState<DocumentRecord[]>([])
  const [folders, setFolders] = useState<LibraryFolder[]>([])
  const [readerProgress, setReaderProgress] = useState<Record<string, number>>({})
  const [recentHistory, setRecentHistory] = useState(loadRecentIds)
  const recentIds = useMemo(() => recentDocumentIds(recentHistory, documents, readerProgress),
    [recentHistory, documents, readerProgress])
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem(LAST_DOCUMENT_KEY))
  const [error, setError] = useState<string | null>(null)
  const [errorDetails, setErrorDetails] = useState<ImportFailureDetail[]>([])
  const [importing, setImporting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const importingRef = useRef(false)
  const loadedRef = useRef(false)
  const loadErrorRef = useRef<string | null>(null)
  useEffect(() => {
    if (loading || loadError) return
    try {
      localStorage.setItem(RECENT_DOCUMENTS_KEY, JSON.stringify(recentIds.slice(0, 100)))
    } catch {
      // 本地设置不可写时仍可使用当前会话的顺序和 SQLite 阅读进度。
    }
  }, [loading, loadError, recentIds])
  const refreshRequestRef = useRef(0)
  const documentsRef = useRef<DocumentRecord[]>([])
  const temporaryDocumentsRef = useRef<DocumentRecord[]>([])
  const selectedIdRef = useRef<string | null>(selectedId)
  const [writes] = useState(() => new DocumentWrites(
    id => documentsRef.current.some(doc => doc.id === id) || temporaryDocumentsRef.current.some(doc => doc.id === id),
    state => window.paperflow.saveReaderState(state),
    forgetIndex
  ))

  useEffect(() => { documentsRef.current = documents }, [documents])
  useEffect(() => { temporaryDocumentsRef.current = temporaryDocuments }, [temporaryDocuments])
  useEffect(() => { selectedIdRef.current = selectedId }, [selectedId])

  const allDocuments = useMemo(() => [...documents, ...temporaryDocuments], [documents, temporaryDocuments])

  const select = useCallback((id: string) => {
    selectedIdRef.current = id
    setSelectedId(id)
    setNotice(null)
    const isTemporary = temporaryDocumentsRef.current.some(item => item.id === id)
    if (!isTemporary) {
      localStorage.setItem(LAST_DOCUMENT_KEY, id)
    }
  }, [])

  const clearSelection = useCallback(() => {
    selectedIdRef.current = CLOSED_ALL_SENTINEL
    setSelectedId(CLOSED_ALL_SENTINEL)
    try {
      localStorage.setItem(LAST_DOCUMENT_KEY, CLOSED_ALL_SENTINEL)
    } catch {
      // 忽略存储配额限制
    }
  }, [])

  const upsertDocumentRecord = useCallback((doc: DocumentRecord) => {
    if (doc.isTemporary) {
      setTemporaryDocuments(current => {
        const next = [doc, ...current.filter(item => item.id !== doc.id)]
        temporaryDocumentsRef.current = next
        return next
      })
    } else {
      setDocuments(current => {
        const next = [doc, ...current.filter(item => item.id !== doc.id)]
        documentsRef.current = next
        return next
      })
    }
  }, [])

  const dismissErrors = useCallback(() => {
    setError(null)
    setErrorDetails([])
  }, [])

  const dismissNotice = useCallback(() => {
    setNotice(null)
  }, [])

  const reportError = useCallback((message: string) => {
    setErrorDetails([])
    setNotice(null)
    setError(message)
  }, [])

  const reportNotice = useCallback((message: string) => {
    setError(null)
    setErrorDetails([])
    setNotice(message)
  }, [])

  const refresh = useCallback(async () => {
    const request = ++refreshRequestRef.current
    // 同一 refresh 也用于后台更新页数；已有列表时保留阅读界面。
    if (!loadedRef.current || loadErrorRef.current !== null) {
      setLoading(true)
      setLoadError(null)
      loadErrorRef.current = null
    }
    try {
      const [nextDocuments, nextTemporaryDocuments, nextFolders, nextProgress] = await Promise.all([
        window.paperflow.listDocuments(),
        window.paperflow.listTemporaryDocuments().catch(() => [] as DocumentRecord[]),
        window.paperflow.listFolders().catch(() => [] as LibraryFolder[]),
        window.paperflow.listReaderProgress().catch(() => ({} as Record<string, number>))
      ])
      if (request !== refreshRequestRef.current) return
      const validIds = new Set([
        ...nextDocuments.map(item => item.id),
        ...nextTemporaryDocuments.map(item => item.id)
      ])
      documentsRef.current = nextDocuments
      temporaryDocumentsRef.current = nextTemporaryDocuments
      setDocuments(nextDocuments)
      setTemporaryDocuments(nextTemporaryDocuments)
      setFolders(nextFolders)
      setReaderProgress(prev => {
        const merged: Record<string, number> = {}
        for (const [id, page] of Object.entries(nextProgress)) {
          if (validIds.has(id)) merged[id] = page
        }
        for (const [id, page] of Object.entries(prev)) {
          if (validIds.has(id)) merged[id] = page
        }
        return merged
      })
      loadedRef.current = true
      loadErrorRef.current = null
      setLoadError(null)
    } catch {
      if (request !== refreshRequestRef.current) return
      const message = '无法读取文献库，请重试。'
      loadErrorRef.current = message
      setLoadError(message)
    } finally {
      if (request === refreshRequestRef.current) setLoading(false)
    }
  }, [])

  const cancelPendingRefresh = useCallback(() => { refreshRequestRef.current++ }, [])

  useEffect(() => {
    void refresh()
    return cancelPendingRefresh
  }, [refresh, cancelPendingRefresh])

  const importPdf = useCallback(async (targetFolderId?: string | null) => {
    // ref 在同一事件循环内生效，全部导入入口共享同一把锁。
    if (importingRef.current) return
    importingRef.current = true
    setImporting(true)
    setError(null)
    setErrorDetails([])
    setNotice(null)
    try {
      const batch = await window.paperflow.importPdf()
      if (!batch.canceled) {
        let importedCount = 0
        let existingCount = 0
        let firstValidDoc: DocumentRecord | null = null

        for (const result of batch.results) {
          if (result.status === 'imported') importedCount += 1
          else existingCount += 1
          let finalDoc = result.document
          if (result.status === 'imported' && targetFolderId) {
            try {
              finalDoc = await window.paperflow.updateDocumentMeta({
                documentId: result.document.id,
                folderId: targetFolderId
              })
            } catch {
              // 保留已导入文献（若目标分类已被删则保留未分类）
            }
          }
          if (!firstValidDoc) firstValidDoc = finalDoc
          // 已成功入库的返回记录先可见，列表刷新失败也不会丢失刚导入项。
          setDocuments(current => {
            const next = [finalDoc, ...current.filter(item => item.id !== finalDoc.id)]
            documentsRef.current = next
            return next
          })
        }

        if (firstValidDoc) {
          select(firstValidDoc.id)
          await refresh()
        }

        const totalSelected = batch.results.length + batch.failures.length
        if (totalSelected === 1) {
          if (importedCount === 1) setNotice('已导入 PDF')
          else if (existingCount === 1) setNotice('这份 PDF 已在文献库中')
        } else if (importedCount + existingCount > 0) {
          const parts: string[] = []
          if (importedCount > 0) parts.push(`新增 ${importedCount} 篇`)
          if (existingCount > 0) parts.push(`已存在 ${existingCount} 篇`)
          if (batch.failures.length > 0) parts.push(`失败 ${batch.failures.length} 篇`)
          setNotice(`批量导入完成：${parts.join('，')}`)
        }

        if (batch.failures.length === 1 && batch.results.length === 0) {
          setError(batch.failures[0].reason)
        } else if (batch.failures.length > 0) {
          setErrorDetails(batch.failures)
          setError(
            batch.failures.length === 1
              ? batch.failures[0].reason
              : `有 ${batch.failures.length} 个文件未能导入：`
          )
        }
      }
    } catch (err: unknown) {
      setError(cleanIpcError(err, '导入失败，请重试。'))
    } finally {
      importingRef.current = false
      setImporting(false)
    }
  }, [refresh, select])

  const importFolder = useCallback(async (parentFolderId?: string | null): Promise<ImportFolderResult | null> => {
    if (importingRef.current) return null
    importingRef.current = true
    setImporting(true)
    setError(null)
    setErrorDetails([])
    setNotice(null)
    try {
      const result = await window.paperflow.importFolder(
        parentFolderId ? { parentFolderId } : undefined
      )
      if (!result.canceled) {
        if ((!selectedIdRef.current || selectedIdRef.current === CLOSED_ALL_SENTINEL) && result.documentIds[0]) {
          select(result.documentIds[0])
        }
        await refresh()
        const skippedNote = result.skippedCount > 0 ? `，跳过 ${result.skippedCount} 项` : ''
        setNotice(
          `已导入文件夹：新增 ${result.importedCount} 篇、复用 ${result.duplicateCount} 篇，归档 ${result.assignedCount} 处，新建 ${result.createdFolderCount} 个分类${skippedNote}`
        )
      }
      return result
    } catch (err: unknown) {
      setError(cleanIpcError(err, '导入本地文件夹失败，请重试。'))
      return null
    } finally {
      importingRef.current = false
      setImporting(false)
    }
  }, [refresh, select])

  const importDroppedFiles = useCallback(async (files: FileList | File[], targetFolderId?: string | null) => {
    const fileList = Array.from(files)
    if (importingRef.current || fileList.length === 0) return
    importingRef.current = true
    setImporting(true)
    setError(null)
    setErrorDetails([])
    setNotice(null)

    let importedCount = 0
    let existingCount = 0
    let lastImportedDocument: DocumentRecord | null = null
    const failures: ImportFailureDetail[] = []

    try {
      for (const file of fileList) {
        const outcome = await importSingleDroppedFile(file)
        if (outcome.failure) {
          failures.push(outcome.failure)
          continue
        }
        const result = outcome.result
        if (!result) continue
        if (result.status === 'imported') importedCount += 1
        else existingCount += 1
        let finalDoc = result.document
        if (result.status === 'imported' && targetFolderId) {
          try {
            finalDoc = await window.paperflow.updateDocumentMeta({
              documentId: result.document.id,
              folderId: targetFolderId
            })
          } catch {
            // 忽略无效分类，保留导入文献
          }
        }
        lastImportedDocument = finalDoc
        setDocuments(current => {
          const next = [finalDoc, ...current.filter(item => item.id !== finalDoc.id)]
          documentsRef.current = next
          return next
        })
      }

      if (lastImportedDocument) {
        select(lastImportedDocument.id)
        await refresh()
      }

      if (fileList.length === 1) {
        if (importedCount === 1) setNotice('已导入 PDF')
        else if (existingCount === 1) setNotice('这份 PDF 已在文献库中')
      } else if (importedCount + existingCount > 0) {
        const parts: string[] = []
        if (importedCount > 0) parts.push(`成功导入 ${importedCount} 篇`)
        if (existingCount > 0) parts.push(`已存在 ${existingCount} 篇`)
        if (failures.length > 0) parts.push(`失败 ${failures.length} 篇`)
        setNotice(`批量导入完成：${parts.join('，')}`)
      }

      if (failures.length > 0) {
        setErrorDetails(failures)
        setError(failures.length === 1 ? failures[0].reason : `有 ${failures.length} 个文件未能导入：`)
      }
    } finally {
      importingRef.current = false
      setImporting(false)
    }
  }, [refresh, select])

  const renameDocument = useCallback(async (documentId: string, displayTitle: string): Promise<boolean> => {
    setError(null)
    setErrorDetails([])
    try {
      const updated = await window.paperflow.renameDocument(documentId, displayTitle)
      setDocuments(current => {
        const next = current.map(item => item.id === documentId ? updated : item)
        documentsRef.current = next
        return next
      })
      await refresh()
      return true
    } catch (err: unknown) {
      setError(cleanIpcError(err, '重命名文献失败，请重试。'))
      return false
    }
  }, [refresh])

  const updateDocumentMeta = useCallback(async (input: UpdateDocumentMetaInput): Promise<boolean> => {
    setError(null)
    setErrorDetails([])
    try {
      const updated = await window.paperflow.updateDocumentMeta(input)
      setDocuments(current => {
        const next = current.map(item => (item.id === input.documentId ? updated : item))
        documentsRef.current = next
        return next
      })
      return true
    } catch (err: unknown) {
      setError(cleanIpcError(err, '更新文献标签或收藏失败，请重试。'))
      return false
    }
  }, [])

  const promoteTemporaryDocument = useCallback(
    async (input: PromoteTemporaryDocumentInput): Promise<DocumentRecord | null> => {
      setError(null)
      setErrorDetails([])
      try {
        const promoted = await window.paperflow.promoteTemporaryDocument(input)
        const nextTemp = temporaryDocumentsRef.current.filter(item => item.id !== promoted.id)
        temporaryDocumentsRef.current = nextTemp
        setTemporaryDocuments(nextTemp)
        setDocuments(current => {
          const next = [promoted, ...current.filter(item => item.id !== promoted.id)]
          documentsRef.current = next
          return next
        })
        if (selectedIdRef.current === promoted.id) {
          localStorage.setItem(LAST_DOCUMENT_KEY, promoted.id)
        }
        await refresh()
        setNotice(`已收入文献库：${promoted.displayTitle || promoted.originalFilename}`)
        return promoted
      } catch (err: unknown) {
        setError(cleanIpcError(err, '收入文献库失败，请重试。'))
        return null
      }
    },
    [refresh]
  )

  const clearTemporaryDocuments = useCallback(async (): Promise<number> => {
    setError(null)
    setErrorDetails([])
    const tempIdSet = new Set(temporaryDocumentsRef.current.map(item => item.id))
    const finish = writes.beginRemoval(tempIdSet)
    try {
      const count = await window.paperflow.clearTemporaryDocuments()
      temporaryDocumentsRef.current = []
      setTemporaryDocuments([])
      if (selectedIdRef.current && tempIdSet.has(selectedIdRef.current)) {
        const fallback = documentsRef.current[0] ?? null
        if (fallback) {
          selectedIdRef.current = fallback.id
          setSelectedId(fallback.id)
          localStorage.setItem(LAST_DOCUMENT_KEY, fallback.id)
        } else {
          selectedIdRef.current = null
          setSelectedId(null)
        }
      }
      await refresh()
      setNotice(`已清空 ${count} 篇临时阅览`)
      return count
    } catch (err: unknown) {
      setError(cleanIpcError(err, '清空临时阅览失败，请重试。'))
      return 0
    } finally {
      finish()
    }
  }, [refresh, writes])

  const createFolder = useCallback(async (input: CreateFolderInput): Promise<LibraryFolder | null> => {
    setError(null)
    setErrorDetails([])
    try {
      const created = await window.paperflow.createFolder(input)
      await refresh()
      return created
    } catch (err: unknown) {
      setError(cleanIpcError(err, '创建分类文件夹失败，请重试。'))
      return null
    }
  }, [refresh])

  const updateFolder = useCallback(async (input: UpdateFolderInput): Promise<LibraryFolder | null> => {
    setError(null)
    setErrorDetails([])
    try {
      const updated = await window.paperflow.updateFolder(input)
      await refresh()
      return updated
    } catch (err: unknown) {
      setError(cleanIpcError(err, '更新分类文件夹失败，请重试。'))
      return null
    }
  }, [refresh])

  const deleteFolder = useCallback(async (folderId: string): Promise<boolean> => {
    setError(null)
    setErrorDetails([])
    try {
      await window.paperflow.deleteFolder(folderId)
      await refresh()
      return true
    } catch (err: unknown) {
      setError(cleanIpcError(err, '删除分类文件夹失败，请重试。'))
      return false
    }
  }, [refresh])

  const updateLocalProgress = useCallback((documentId: string, pageNumber: number) => {
    if (!documentId || pageNumber < 1) return
    setRecentHistory(prev => prev[0] === documentId ? prev : [documentId, ...prev.filter(id => id !== documentId)].slice(0, 100))
    setReaderProgress(prev => (prev[documentId] === pageNumber ? prev : { ...prev, [documentId]: pageNumber }))
  }, [])

  const deleteDocument = useCallback(async (documentId: string, temporaryOnly = false): Promise<boolean> => {
    setError(null)
    setErrorDetails([])
    const finish = writes.beginRemoval([documentId])
    try {
      const isTemporaryDoc = temporaryDocumentsRef.current.some(item => item.id === documentId)
      await window.paperflow.deleteDocument(documentId, temporaryOnly || isTemporaryDoc)
      if (isTemporaryDoc) {
        const remainingTemp = temporaryDocumentsRef.current.filter(item => item.id !== documentId)
        temporaryDocumentsRef.current = remainingTemp
        setTemporaryDocuments(remainingTemp)
        if (selectedIdRef.current === documentId && selectedIdRef.current !== CLOSED_ALL_SENTINEL) {
          const nextDoc = documentsRef.current[0] ?? remainingTemp[0] ?? null
          if (nextDoc) {
            selectedIdRef.current = nextDoc.id
            setSelectedId(nextDoc.id)
            if (!nextDoc.isTemporary) localStorage.setItem(LAST_DOCUMENT_KEY, nextDoc.id)
          } else {
            selectedIdRef.current = null
            setSelectedId(null)
          }
        }
      } else {
        const currentDocs = documentsRef.current
        const index = currentDocs.findIndex(item => item.id === documentId)
        const remaining = currentDocs.filter(item => item.id !== documentId)
        const wasExplicitlyClosed = selectedIdRef.current === CLOSED_ALL_SENTINEL
        const effectiveSelected = wasExplicitlyClosed
          ? null
          : (currentDocs.find(item => item.id === selectedIdRef.current) ?? currentDocs[0] ?? null)
        documentsRef.current = remaining
        setDocuments(remaining)
        if (!wasExplicitlyClosed && (selectedIdRef.current === documentId || effectiveSelected?.id === documentId)) {
          const next = index >= 0 ? (remaining[index] ?? remaining[index - 1] ?? remaining[0] ?? null) : (remaining[0] ?? null)
          if (next) {
            selectedIdRef.current = next.id
            setSelectedId(next.id)
            localStorage.setItem(LAST_DOCUMENT_KEY, next.id)
          } else {
            selectedIdRef.current = null
            setSelectedId(null)
            localStorage.removeItem(LAST_DOCUMENT_KEY)
          }
        }
      }
      await refresh()
      return true
    } catch (err: unknown) {
      // 文件删除可能晚于数据库提交，恢复进度写入前以在库记录为准。
      await refresh()
      setError(cleanIpcError(err, '删除文献失败，请重试。'))
      return false
    } finally {
      finish()
    }
  }, [refresh, writes])

  const resetLibrary = useCallback(async (): Promise<boolean> => {
    setError(null)
    setErrorDetails([])
    setNotice(null)
    const finish = writes.beginRemoval([...documentsRef.current, ...temporaryDocumentsRef.current].map(doc => doc.id))
    try {
      const res = await window.paperflow.resetLibrary()
      ++refreshRequestRef.current
      documentsRef.current = []
      temporaryDocumentsRef.current = []
      setDocuments([])
      setTemporaryDocuments([])
      setFolders([])
      setReaderProgress({})
      selectedIdRef.current = null
      setSelectedId(null)
      localStorage.removeItem(LAST_DOCUMENT_KEY)
      setNotice(
        `已重置文献库（清空 ${res.deletedDocuments} 篇文献与 ${res.deletedFolders} 个分类，已保留翻译配置）`
      )
      return true
    } catch (err: unknown) {
      await refresh()
      setError(cleanIpcError(err, '重置文献库失败，请重试。'))
      return false
    } finally {
      finish()
    }
  }, [refresh, writes])

  return {
    writes,
    documents,
    temporaryDocuments,
    allDocuments,
    folders,
    readerProgress,
    recentIds,
    selected: resolveSelectedLibraryDocument(selectedId, documents, temporaryDocuments),
    importing,
    error,
    errorDetails,
    loading,
    loadError,
    notice,
    select,
    clearSelection,
    upsertDocumentRecord,
    importPdf,
    importFolder,
    importDroppedFiles,
    renameDocument,
    updateDocumentMeta,
    promoteTemporaryDocument,
    clearTemporaryDocuments,
    createFolder,
    updateFolder,
    deleteFolder,
    updateLocalProgress,
    deleteDocument,
    resetLibrary,
    dismissErrors,
    dismissNotice,
    reportError,
    reportNotice,
    refresh
  }
}
