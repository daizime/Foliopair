import { useEffect, useState } from 'react'
import type { DocumentRecord } from '../../../../shared/contracts'
import {
  EMPTY_STAGE_ENCOURAGEMENTS,
  pickEmptyStageEncouragement,
  type EmptyStageEncouragement
} from './empty-stage'

export {
  EMPTY_STAGE_ENCOURAGEMENTS,
  pickEmptyStageEncouragement,
  type EmptyStageEncouragement
}

function EmptySpreadBookIcon(): React.JSX.Element {
  return (
    <svg
      width="56"
      height="44"
      viewBox="0 0 56 44"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* 左页与右页展开轮廓 */}
      <path d="M5 10.5C5 8.843 6.343 7.5 8 7.5h15c2.761 0 5 2.239 5 5v23.5c-1.8-1.45-4.1-2.25-6.6-2.25H8c-1.657 0-3-1.343-3-3V10.5Z" />
      <path d="M51 10.5c0-1.657-1.343-3-3-3H33c-2.761 0-5 2.239-5 5v23.5c1.8-1.45 4.1-2.25 6.6-2.25H48c1.657 0 3-1.343 3-3V10.5Z" />
      {/* 双页对照排版示意线 */}
      <path d="M11 14.5h11M11 19.5h11M11 24.5h8" opacity="0.52" />
      <path className="reader-placeholder__icon-accent" d="M34 14.5h11M34 19.5h11M34 24.5h8.5" />
      {/* 右页轻书签 */}
      <path className="reader-placeholder__icon-accent" d="M41.5 7.5v7.5l2.25-1.65L46 15V7.5" />
    </svg>
  )
}

export interface EmptyReaderStageProps {
  libraryCount: number
  importing: boolean
  libraryCollapsed: boolean
  resumeDocument: DocumentRecord | null
  recent: Array<{ document: DocumentRecord; page?: number }>
  initialQuoteIndex: number
  onExample?(): void
  onImportPdf(): void
  onOpenWebPdf(): void
  onResumeDocument(docId: string): void
  onExpandLibrary(): void
}

/** 初次无文献或关闭当前全部 PDF 时在完整阅读视口中心展示的鼓励引导台。 */
export function EmptyReaderStage({
  libraryCount,
  importing,
  libraryCollapsed,
  resumeDocument,
  recent,
  initialQuoteIndex,
  onExample,
  onImportPdf,
  onOpenWebPdf,
  onResumeDocument,
  onExpandLibrary
}: EmptyReaderStageProps): React.JSX.Element {
  const [quoteIndex, setQuoteIndex] = useState(initialQuoteIndex)

  useEffect(() => {
    setQuoteIndex(initialQuoteIndex)
  }, [initialQuoteIndex])

  const quote = pickEmptyStageEncouragement(quoteIndex)
  const hasClosedAllExisting = libraryCount > 0
  const resumeLabel = resumeDocument ? resumeDocument.displayTitle || resumeDocument.originalFilename : ''

  return (
    <div className="reader-placeholder reader-placeholder--stage" data-testid="empty-reader-stage">
      <div className="reader-placeholder__icon-wrap" data-testid="empty-reader-icon">
        <EmptySpreadBookIcon />
      </div>
      <div className="reader-placeholder__eyebrow">
        {hasClosedAllExisting
          ? `工作台已清空 · 文献库中共有 ${libraryCount} 篇文献`
          : 'Foliopair 双栏对照阅读工作台'}
      </div>
      <h1>{quote.headline}</h1>
      <div className="reader-placeholder__quote-row">
        <p data-testid="empty-stage-quote-subline">{quote.subline}</p>
        <button
          type="button"
          className="reader-placeholder__next-quote"
          data-testid="empty-stage-next-quote-btn"
          title="换一句鼓励语"
          onClick={() => setQuoteIndex(prev => prev + 1)}
        >
          换一句
        </button>
      </div>
      <div className="reader-placeholder__actions">
        {hasClosedAllExisting && resumeDocument ? (
          <>
            <button
              type="button"
              className="reader-placeholder__import"
              data-testid="empty-stage-resume-btn"
              title={`继续阅读「${resumeLabel}」`}
              onClick={() => onResumeDocument(resumeDocument.id)}
            >
              继续阅读最近文献
            </button>
            <button
              type="button"
              className="reader-placeholder__secondary"
              aria-label="选择 PDF 文件"
              disabled={importing}
              onClick={onImportPdf}
            >
              {importing ? '正在导入…' : '选择 PDF 文件'}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="reader-placeholder__import"
              aria-label="选择 PDF 文件"
              disabled={importing}
              onClick={onImportPdf}
            >
              {importing ? '正在导入…' : '选择 PDF 文件'}
            </button>
            <button
              type="button"
              className="reader-placeholder__secondary"
              onClick={onOpenWebPdf}
            >
              从网页链接打开
            </button>
          </>
        )}
        {onExample && <button type="button" className="reader-placeholder__ghost" onClick={onExample}>体验示例论文</button>}
        {libraryCollapsed && hasClosedAllExisting ? (
          <button
            type="button"
            className="reader-placeholder__ghost"
            data-testid="empty-stage-expand-library-btn"
            onClick={onExpandLibrary}
          >
            展开文献库
          </button>
        ) : null}
      </div>
      {recent.length > 0 && (
        <nav className="reader-recent" aria-label="最近阅读">
          {recent.map(({ document, page }) => (
            <button key={document.id} type="button" onClick={() => onResumeDocument(document.id)}
              title={document.displayTitle || document.originalFilename}>
              <span>{document.displayTitle || document.originalFilename}</span>
              <small>{page ? `第 ${page} 页` : '打开'}</small>
            </button>
          ))}
        </nav>
      )}
      <p className="reader-placeholder__detail">
        {hasClosedAllExisting
          ? '可从左侧文献库点击或拖拽文献到此处打开，也支持直接拖入新的本地 PDF 文件。'
          : '支持将本地 PDF 直接拖入窗口阅读；重新打开文献时会自动恢复上次的页码和缩放。'}
      </p>
    </div>
  )
}
