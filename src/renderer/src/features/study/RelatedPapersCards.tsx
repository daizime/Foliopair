import { useState } from 'react'
import type {
  DocumentRecord,
  RecommendedRelatedPaper,
  RelatedPaperRecommendationPayload
} from '../../../../shared/contracts'
import { findMatchingPendingWebImport, type PendingWebImportItem } from '../library/pending-web-imports'

export interface RelatedPapersCardsProps {
  payload: RelatedPaperRecommendationPayload
  libraryDocuments?: readonly DocumentRecord[]
  temporaryDocuments?: readonly DocumentRecord[]
  pendingWebImports?: readonly PendingWebImportItem[]
  onOpenRecommendedPaper?(input: {
    url: string
    title: string
    temporary: boolean
    meta?: string
  }): Promise<{ ok: boolean; status?: string; viaAuthWindow?: boolean; pendingId?: string; error?: string }>
  onOpenLocalDocument?(docId: string): void
  onPromoteTemporaryDocument?(docId: string): Promise<void>
  onVerifyPendingImport?(pendingId: string): void
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

function findMatchingLocalDoc(
  paper: RecommendedRelatedPaper,
  docs: readonly DocumentRecord[] | undefined
): DocumentRecord | null {
  if (!docs || docs.length === 0) return null
  const targetTitle = normalizeTitleKey(paper.title)
  const urls = new Set([paper.pdfUrl, paper.landingUrl].filter((u): u is string => Boolean(u)))
  for (const doc of docs) {
    if (doc.sourceUrl && urls.has(doc.sourceUrl)) return doc
    const docDisplay = normalizeTitleKey(doc.displayTitle)
    const docFile = normalizeTitleKey(doc.originalFilename.replace(/\.pdf$/i, ''))
    if (targetTitle && ((docDisplay && docDisplay === targetTitle) || (docFile && docFile === targetTitle))) {
      return doc
    }
  }
  return null
}

function formatStatusLabel(status: RecommendedRelatedPaper['verificationStatus']): {
  label: string
  className: string
} {
  if (status === 'verified-oa') {
    return { label: '已核验 OA PDF', className: 'is-oa' }
  }
  if (status === 'verified-paywall') {
    return { label: '需认证页面', className: 'is-paywall' }
  }
  return { label: '未核验链接', className: 'is-unverified' }
}

export function RelatedPapersCards({
  payload,
  libraryDocuments,
  temporaryDocuments,
  pendingWebImports = [],
  onOpenRecommendedPaper,
  onOpenLocalDocument,
  onPromoteTemporaryDocument,
  onVerifyPendingImport
}: RelatedPapersCardsProps): React.JSX.Element {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [cardFeedback, setCardFeedback] = useState<Record<string, { text: string; isError?: boolean }>>({})

  const handleOpenPaper = async (paper: RecommendedRelatedPaper, temporary: boolean): Promise<void> => {
    const targetUrl = paper.pdfUrl || paper.landingUrl
    if (!targetUrl || !onOpenRecommendedPaper || busyKey) return
    const key = `${paper.id}:${temporary ? 'temp' : 'lib'}`
    const metaLabel = [paper.year ? String(paper.year) : '', paper.venue].filter(Boolean).join(' · ')
    setBusyKey(key)
    setCardFeedback(prev => ({
      ...prev,
      [paper.id]: {
        text:
          paper.verificationStatus === 'verified-oa'
            ? temporary
              ? '正在直连加载开放获取 PDF…'
              : '正在后台下载并写入左侧文献库…'
            : temporary
              ? '正在尝试直连，遇 403 将在主窗口内嵌标签页打开验证…'
              : '正在后台尝试直连（含已保存登录态），遇 403 将加入左侧待验证队列…'
      }
    }))
    try {
      const outcome = await onOpenRecommendedPaper({
        url: targetUrl,
        title: paper.title,
        temporary,
        ...(metaLabel ? { meta: metaLabel } : {})
      })
      if (outcome.ok) {
        setCardFeedback(prev => ({
          ...prev,
          [paper.id]: {
            text:
              outcome.status === 'queued-auth'
                ? '遇 403 / 登录墙，已加入左侧「待验证获取」队列（不打断当前阅读）'
                : outcome.status === 'web-tab-opened'
                  ? '已在主窗口标签页打开内嵌验证，捕获 PDF 后将自动转为双栏阅读'
                  : temporary
                    ? '已在新标签页打开临时阅览'
                    : '已静默下载并存入左侧文献库'
          }
        }))
      } else if (outcome.status === 'canceled') {
        setCardFeedback(prev => ({
          ...prev,
          [paper.id]: { text: '已关闭内嵌验证页，未完成导入' }
        }))
      } else {
        setCardFeedback(prev => ({
          ...prev,
          [paper.id]: { text: outcome.error || '加载失败，请改用浏览器查看。', isError: true }
        }))
      }
    } catch (err: unknown) {
      setCardFeedback(prev => ({
        ...prev,
        [paper.id]: {
          text: err instanceof Error ? err.message : String(err),
          isError: true
        }
      }))
    } finally {
      setBusyKey(null)
    }
  }

  const handlePromote = async (paperId: string, docId: string): Promise<void> => {
    if (!onPromoteTemporaryDocument || busyKey) return
    setBusyKey(`${paperId}:promote`)
    try {
      await onPromoteTemporaryDocument(docId)
      setCardFeedback(prev => ({
        ...prev,
        [paperId]: { text: '已收入正式文献库' }
      }))
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="ai-related-papers" data-testid="ai-chat-related-papers">
      {payload.papers.map(paper => {
        const badge = formatStatusLabel(paper.verificationStatus)
        const matchedLibrary = findMatchingLocalDoc(paper, libraryDocuments)
        const matchedTemp = !matchedLibrary ? findMatchingLocalDoc(paper, temporaryDocuments) : null
        const matchedPending =
          !matchedLibrary && !matchedTemp
            ? findMatchingPendingWebImport(pendingWebImports, {
                url: paper.pdfUrl,
                landingUrl: paper.landingUrl,
                title: paper.title
              })
            : null
        const targetUrl = paper.pdfUrl || paper.landingUrl
        const isCardBusy = busyKey !== null && busyKey.startsWith(`${paper.id}:`)
        const feedback = cardFeedback[paper.id]
        const metaParts = [
          paper.authors.slice(0, 3).join(', '),
          paper.year ? String(paper.year) : '',
          paper.venue,
          paper.citationCount !== null ? `引用 ${paper.citationCount}` : ''
        ].filter(Boolean)

        return (
          <article key={paper.id} className="ai-related-paper-card" data-testid="ai-related-paper-card">
            <div className="ai-related-paper-card__top">
              <span
                className={`ai-related-paper__badge ${badge.className}`}
                data-testid="ai-related-paper-status"
              >
                {badge.label}
              </span>
              {paper.doi ? <span className="ai-related-paper__doi">DOI: {paper.doi}</span> : null}
            </div>

            <h4 className="ai-related-paper-card__title">{paper.title}</h4>
            {metaParts.length > 0 ? (
              <div className="ai-related-paper-card__meta">{metaParts.join(' · ')}</div>
            ) : null}

            <p className="ai-related-paper-card__reason">{paper.reason}</p>
            <div className="ai-related-paper-card__note">{paper.verificationNote}</div>

            {feedback ? (
              <div
                className={`ai-related-paper-card__feedback${feedback.isError ? ' is-error' : ''}`}
                role={feedback.isError ? 'alert' : 'status'}
              >
                {feedback.text}
              </div>
            ) : null}

            <div className="ai-related-paper-card__actions">
              {matchedLibrary ? (
                <>
                  <span className="ai-related-paper__local-pill is-library">已在文献库</span>
                  {onOpenLocalDocument ? (
                    <button
                      type="button"
                      className="is-secondary"
                      onClick={() => onOpenLocalDocument(matchedLibrary.id)}
                    >
                      打开阅读
                    </button>
                  ) : null}
                </>
              ) : matchedTemp ? (
                <>
                  <span className="ai-related-paper__local-pill is-temp">临时阅览中</span>
                  {onOpenLocalDocument ? (
                    <button
                      type="button"
                      className="is-secondary"
                      onClick={() => onOpenLocalDocument(matchedTemp.id)}
                    >
                      打开
                    </button>
                  ) : null}
                  {onPromoteTemporaryDocument ? (
                    <button
                      type="button"
                      className="is-primary"
                      disabled={busyKey !== null}
                      onClick={() => void handlePromote(paper.id, matchedTemp.id)}
                    >
                      收入文献库
                    </button>
                  ) : null}
                </>
              ) : matchedPending ? (
                <>
                  <span className="ai-related-paper__local-pill is-temp">
                    {matchedPending.status === 'downloading'
                      ? '后台下载中…'
                      : matchedPending.status === 'verifying'
                        ? '主窗口验证中'
                        : '左侧待验证'}
                  </span>
                  {matchedPending.status !== 'downloading' && onVerifyPendingImport ? (
                    <button
                      type="button"
                      className="is-primary"
                      data-testid="ai-paper-verify-btn"
                      onClick={() => onVerifyPendingImport(matchedPending.id)}
                    >
                      去主窗口验证
                    </button>
                  ) : null}
                  {paper.landingUrl ? (
                    <button
                      type="button"
                      className="is-ghost"
                      onClick={() => void window.paperflow.openExternalUrl(paper.landingUrl!)}
                    >
                      网页查看
                    </button>
                  ) : null}
                </>
              ) : targetUrl ? (
                <>
                  <button
                    type="button"
                    className="is-primary"
                    data-testid="ai-paper-temp-open-btn"
                    disabled={busyKey !== null}
                    onClick={() => void handleOpenPaper(paper, true)}
                  >
                    {isCardBusy && busyKey?.endsWith(':temp') ? '正在打开…' : '临时阅览'}
                  </button>
                  <button
                    type="button"
                    className="is-secondary"
                    data-testid="ai-paper-import-btn"
                    disabled={busyKey !== null}
                    onClick={() => void handleOpenPaper(paper, false)}
                  >
                    {isCardBusy && busyKey?.endsWith(':lib') ? '正在入库…' : '直接入库'}
                  </button>
                  {paper.landingUrl ? (
                    <button
                      type="button"
                      className="is-ghost"
                      onClick={() => void window.paperflow.openExternalUrl(paper.landingUrl!)}
                    >
                      网页查看
                    </button>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  className="is-ghost"
                  onClick={() =>
                    void window.paperflow.openExternalUrl(
                      `https://scholar.google.com/scholar?q=${encodeURIComponent(paper.title)}`
                    )
                  }
                >
                  浏览器检索
                </button>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}
