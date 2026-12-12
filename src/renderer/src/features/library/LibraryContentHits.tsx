import { useEffect, useState } from 'react'
import type { LibrarySearchHit, LibrarySearchScope } from '../../../../shared/contracts'

const filters: Record<LibrarySearchScope, string> = {
  content: '全部', annotation: '批注', translation: '译文'
}

function MatchedSnippet({ text, query }: { text: string; query: string }): React.JSX.Element {
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  if (index < 0) return <>{text}</>
  return <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>
}

interface Props {
  query: string
  revision: object
  onJump?(hit: LibrarySearchHit): void
}

export function LibraryContentHits({ query, revision, onJump }: Props): React.JSX.Element {
  const [scope, setScope] = useState<LibrarySearchScope>('content')
  const [hits, setHits] = useState<LibrarySearchHit[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    setHits(null)
    setFailed(false)
    const timer = window.setTimeout(() => {
      void window.paperflow.searchLibrary(query, scope).then(results => {
        if (!cancelled) setHits(results)
      }).catch(() => {
        if (!cancelled) setFailed(true)
      })
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, scope, revision])

  return (
    <section className="library-cross-hits" aria-label="批注与译文匹配结果">
      <div className="library-cross-filters" role="group" aria-label="内容来源">
        {(Object.keys(filters) as LibrarySearchScope[]).map(key => (
          <button key={key} type="button" aria-pressed={scope === key} onClick={() => setScope(key)}>
            {filters[key]}
          </button>
        ))}
      </div>
      <p className="library-result-count" role="status">
        {failed ? '未能检索，请重新搜索' : !hits ? '正在检索…' :
          `显示 ${hits.length} 条 · ${scope === 'content' ? '每类最多 25 条' : '最多 50 条'}`}
      </p>
      {hits?.length ? (
        <ul className="library-cross-hit-list">
          {hits.map((hit, idx) => (
            <li key={hit.annotationId ?? `${hit.documentId}-${hit.pageNumber}-${idx}`}>
              <button type="button" className="library-cross-hit-btn" onClick={() => onJump?.(hit)}>
                <span className="library-cross-hit-meta">
                  <span className={`library-hit-badge library-hit-badge--${hit.source}`}>
                    {hit.source === 'annotation' ? '批注' : '译文'}
                  </span>
                  <span className="library-cross-hit-title">{hit.displayTitle}</span>
                  {hit.pageNumber !== null && <span className="library-cross-hit-page">P.{hit.pageNumber}</span>}
                </span>
                <span className="library-cross-hit-snippet"><MatchedSnippet text={hit.snippet} query={query} /></span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
