import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import type { AiMessageCitation } from '../../../../shared/contracts'
import {
  hasExplicitRefMarkers,
  normalizeInlineQuoteMarkers,
  parseInlineCitationsAndQuotes
} from './citation-inline'
import { parseMarkdownBlocks, type MarkdownBlock } from './markdown-parser'

export { parseMarkdownBlocks, type MarkdownBlock }

interface HoveredCitationState {
  citation: AiMessageCitation
  matchedQuoteText?: string
  top: number
  left: number
  width: number
  placement: 'above' | 'below'
}

interface InlineRenderContext {
  citations?: readonly AiMessageCitation[]
  allowNumericFallback: boolean
  onJumpToPage?: (pageNumber: number) => void
  onJumpToCitation?: (citation: AiMessageCitation, matchedQuoteText?: string) => void
  onCitationEnter: (citation: AiMessageCitation, el: HTMLElement, matchedQuoteText?: string) => void
  onCitationLeave: () => void
  onCitationClick: (citation: AiMessageCitation, matchedQuoteText?: string) => void
}

function renderPlainWithCitationsAndLinks(
  text: string,
  ctx: InlineRenderContext,
  keyPrefix = 'seg'
): ReactNode {
  if (!text) return text
  const parts = parseInlineCitationsAndQuotes(text, ctx.citations ?? [], {
    allowNumericFallback: ctx.allowNumericFallback
  })
  if (parts.length === 0 || (parts.length === 1 && parts[0].kind === 'text')) {
    return text
  }
  return parts.map((part, idx) => {
    if (part.kind === 'text') return part.value
    if (part.kind === 'page-ref') {
      if (!ctx.onJumpToPage) return part.label
      return (
        <button
          key={`${keyPrefix}-p-${idx}`}
          type="button"
          className="ai-md-page-link"
          data-testid={`ai-page-jump-${part.pageNumber}`}
          data-page-jump={part.pageNumber}
          title={`点击跳转到第 ${part.pageNumber} 页`}
          onClick={() => ctx.onJumpToPage?.(part.pageNumber)}
        >
          {part.label}
        </button>
      )
    }
    if (part.kind === 'quote') {
      return (
        <button
          key={`${keyPrefix}-q-${idx}`}
          type="button"
          className="ai-md-quote-link"
          data-testid="ai-citation-quote"
          data-citation-ref={part.citation.refId}
          data-citation-page={part.citation.pageNumber}
          aria-label={`引用原文：第 ${part.citation.pageNumber} 页（悬停查看原文，点击定位）`}
          onPointerEnter={event => ctx.onCitationEnter(part.citation, event.currentTarget, part.innerText)}
          onPointerLeave={ctx.onCitationLeave}
          onFocus={event => ctx.onCitationEnter(part.citation, event.currentTarget, part.innerText)}
          onBlur={ctx.onCitationLeave}
          onClick={() => ctx.onCitationClick(part.citation, part.innerText)}
        >
          {part.openQuote}
          {part.innerText}
          {part.closeQuote}
        </button>
      )
    }
    return (
      <button
        key={`${keyPrefix}-c-${idx}`}
        type="button"
        className="ai-md-cite-badge"
        data-testid={`ai-citation-badge-${part.citation.refId}`}
        data-citation-ref={part.citation.refId}
        data-citation-page={part.citation.pageNumber}
        aria-label={`引用依据 ${part.displayLabel}（第 ${part.citation.pageNumber} 页）`}
        onPointerEnter={event => ctx.onCitationEnter(part.citation, event.currentTarget)}
        onPointerLeave={ctx.onCitationLeave}
        onFocus={event => ctx.onCitationEnter(part.citation, event.currentTarget)}
        onBlur={ctx.onCitationLeave}
        onClick={() => ctx.onCitationClick(part.citation)}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">
          <path
            d="M9.5 9.5L2.75 2.75M2.75 2.75H8M2.75 2.75V8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    )
  })
}

function renderInlineMarkdown(text: string, ctx: InlineRenderContext): ReactNode[] {
  const normalizedText = normalizeInlineQuoteMarkers(text)
  const nodes: ReactNode[] = []
  const tokenRe = /(`[^`]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = tokenRe.exec(normalizedText)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(renderPlainWithCitationsAndLinks(normalizedText.slice(lastIndex, match.index), ctx, `t-${key++}`))
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`tok-${key++}`} className="ai-md-inline-code">
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`tok-${key++}`}>
          {renderPlainWithCitationsAndLinks(token.slice(2, -2), ctx, `b-${key}`)}
        </strong>
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`tok-${key++}`}>
          {renderPlainWithCitationsAndLinks(token.slice(1, -1), ctx, `i-${key}`)}
        </em>
      )
    }
    lastIndex = tokenRe.lastIndex
  }

  if (lastIndex < normalizedText.length) {
    nodes.push(renderPlainWithCitationsAndLinks(normalizedText.slice(lastIndex), ctx, `t-${key++}`))
  }
  return nodes
}

export function MarkdownMessage({
  content,
  citations,
  onJumpToPage,
  onJumpToCitation
}: {
  content: string
  citations?: readonly AiMessageCitation[]
  onJumpToPage?: (pageNumber: number) => void
  onJumpToCitation?: (citation: AiMessageCitation, matchedQuoteText?: string) => void
}): React.JSX.Element {
  const [hoveredPopover, setHoveredPopover] = useState<HoveredCitationState | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  const cancelCloseTimer = useCallback((): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const closePopoverNow = useCallback((): void => {
    cancelCloseTimer()
    setHoveredPopover(null)
  }, [cancelCloseTimer])

  const openPopover = useCallback(
    (citation: AiMessageCitation, anchorEl: HTMLElement, matchedQuoteText?: string): void => {
      cancelCloseTimer()
      const rect = anchorEl.getBoundingClientRect()
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1024
      const vh = typeof window !== 'undefined' ? window.innerHeight : 768
      const width = Math.min(388, Math.max(240, vw - 24))
      const rawLeft = rect.left + rect.width / 2 - width / 2
      const left = Math.max(12, Math.min(vw - width - 12, rawLeft))
      const placeAbove = rect.top >= Math.min(256, Math.max(176, vh * 0.36))
      setHoveredPopover({
        citation,
        ...(matchedQuoteText ? { matchedQuoteText } : {}),
        left,
        width,
        placement: placeAbove ? 'above' : 'below',
        top: placeAbove ? Math.max(12, rect.top - 8) : Math.min(vh - 16, rect.bottom + 8)
      })
    },
    [cancelCloseTimer]
  )

  const scheduleClosePopover = useCallback((): void => {
    cancelCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setHoveredPopover(null)
    }, 200)
  }, [cancelCloseTimer])

  useEffect(() => () => cancelCloseTimer(), [cancelCloseTimer])

  useEffect(() => {
    if (!hoveredPopover) return
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') {
        closePopoverNow()
      }
    }
    const onScroll = (event: Event): void => {
      const target = event.target
      if (target instanceof Node && popoverRef.current?.contains(target)) {
        return
      }
      closePopoverNow()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [hoveredPopover, closePopoverNow])

  const blocks = parseMarkdownBlocks(content)
  const allowNumericFallback = Boolean(citations && citations.length > 0 && !hasExplicitRefMarkers(content))
  const ctx: InlineRenderContext = {
    citations,
    allowNumericFallback,
    onJumpToPage,
    onJumpToCitation,
    onCitationEnter: openPopover,
    onCitationLeave: scheduleClosePopover,
    onCitationClick: (citation, matchedQuoteText) => {
      closePopoverNow()
      onJumpToCitation?.(citation, matchedQuoteText)
    }
  }

  const handlePopoverKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!hoveredPopover) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const target = hoveredPopover.citation
      const matchedQuote = hoveredPopover.matchedQuoteText
      closePopoverNow()
      onJumpToCitation?.(target, matchedQuote)
    }
  }

  return (
    <div className="ai-md">
      {blocks.map((block, index) => {
        if (block.type === 'heading') {
          if (block.level === 1) return <h2 key={index} className="ai-md-h ai-md-h1">{renderInlineMarkdown(block.text, ctx)}</h2>
          if (block.level === 2) return <h3 key={index} className="ai-md-h ai-md-h2">{renderInlineMarkdown(block.text, ctx)}</h3>
          return <h4 key={index} className="ai-md-h ai-md-h3">{renderInlineMarkdown(block.text, ctx)}</h4>
        }
        if (block.type === 'code') {
          return (
            <pre key={index} className="ai-md-pre">
              {block.lang ? <span className="ai-md-pre__lang">{block.lang}</span> : null}
              <code>{block.code}</code>
            </pre>
          )
        }
        if (block.type === 'table') {
          return (
            <div key={index} className="ai-md-table-wrap">
              <table className="ai-md-table">
                <thead>
                  <tr>
                    {block.headers.map((head, hIdx) => (
                      <th key={hIdx}>{renderInlineMarkdown(head, ctx)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx}>{renderInlineMarkdown(cell, ctx)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote key={index} className="ai-md-quote">
              {block.lines.map((line, lIdx) => (
                <div key={lIdx}>{renderInlineMarkdown(line, ctx)}</div>
              ))}
            </blockquote>
          )
        }
        if (block.type === 'ul') {
          return (
            <ul key={index} className="ai-md-list">
              {block.items.map((item, iIdx) => (
                <li key={iIdx}>{renderInlineMarkdown(item, ctx)}</li>
              ))}
            </ul>
          )
        }
        if (block.type === 'ol') {
          return (
            <ol key={index} className="ai-md-list">
              {block.items.map((item, iIdx) => (
                <li key={iIdx}>{renderInlineMarkdown(item, ctx)}</li>
              ))}
            </ol>
          )
        }
        if (block.type === 'hr') {
          return <hr key={index} className="ai-md-hr" />
        }
        return (
          <p key={index} className="ai-md-p">
            {renderInlineMarkdown(block.text, ctx)}
          </p>
        )
      })}
      {hoveredPopover && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={popoverRef}
              className={`ai-citation-popover ai-citation-popover--${hoveredPopover.placement}`}
              data-testid="ai-citation-popover"
              data-citation-ref={hoveredPopover.citation.refId}
              data-citation-page={hoveredPopover.citation.pageNumber}
              role="button"
              tabIndex={0}
              aria-label={`点击定位第 ${hoveredPopover.citation.pageNumber} 页引用原文`}
              style={{
                left: `${hoveredPopover.left}px`,
                top: `${hoveredPopover.top}px`,
                width: `${hoveredPopover.width}px`
              }}
              onPointerEnter={cancelCloseTimer}
              onPointerLeave={scheduleClosePopover}
              onKeyDown={handlePopoverKeyDown}
              onClick={() => {
                const target = hoveredPopover.citation
                const matchedQuote = hoveredPopover.matchedQuoteText
                closePopoverNow()
                onJumpToCitation?.(target, matchedQuote)
              }}
            >
              <div className="ai-citation-popover__body">{hoveredPopover.citation.quoteText}</div>
              <div className="ai-citation-popover__footer">
                {`跳转到[${hoveredPopover.citation.refId}]${hoveredPopover.citation.paneLabel ? ` · ${hoveredPopover.citation.paneLabel}` : ''} · 第 ${hoveredPopover.citation.pageNumber} 页`}
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
