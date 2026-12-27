import { useEffect, useRef, useState } from 'react'
import type { LibrarySearchHit, LibrarySearchScope } from '../../../../shared/contracts'
import type { OriginalIndexController } from './useOriginalIndex'

const filters: Record<LibrarySearchScope, string> = {
  content: '全部', original: '原文', annotation: '批注', translation: '译文'
}

export function OriginalIndexProgress({ index }: { index: OriginalIndexController }): React.JSX.Element {
  const { completed, total, failed, running, paused, currentTitle, indexedPages, emptyPages } = index
  const complete = total > 0 && completed === total
  const label = running ? '正在索引' : paused ? '索引已暂停' : complete ? '索引完成' : '原文索引'
  const action = running ? '暂停' : paused ? '继续' : failed ? '重试' : complete ? '重新检查' : '开始索引'
  return (
    <div className="library-original-index" data-testid="original-index">
      <div className="library-original-index__header">
        <span>{label} · {completed}/{total} 篇</span>
        <button type="button" onClick={running ? index.pause : index.start}>
          {action}
        </button>
      </div>
      <progress aria-label="原文索引进度" max={Math.max(1, total)} value={completed} />
      <div className="library-original-index__detail" title={running ? currentTitle : undefined}>
        已索引 {indexedPages} 页{running && currentTitle ? ` · ${currentTitle}` : ' · 仅在本机处理'}
      </div>
      {emptyPages > 0 && <div>{emptyPages} 页没有可检索的文字</div>}
      {failed > 0 && <div>{failed} 篇索引不完整，可重试</div>}
    </div>
  )
}

function MatchedSnippet({ text, query }: { text: string; query: string }): React.JSX.Element {
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  if (index < 0) return <>{text}</>
  return <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>
}

interface Props {
  query: string
  revision: object
  originalIndex: OriginalIndexController
  onJump?(hit: LibrarySearchHit): void
}

export function LibraryContentHits({ query, revision, originalIndex, onJump }: Props): React.JSX.Element {
  const [scope, setScope] = useState<LibrarySearchScope>('content')
  const [result, setResult] = useState<{
    query: string; scope: LibrarySearchScope; hits: LibrarySearchHit[] | null
  } | null>(null)
  const hits = result?.query === query && result.scope === scope ? result.hits : undefined
  const searchesOriginal = scope === 'original' || scope === 'content'
  const indexing = searchesOriginal && originalIndex.running
  const currentRevision = useRef(originalIndex.revision)
  currentRevision.current = originalIndex.revision
  const [liveRevision, setLiveRevision] = useState(originalIndex.revision)
  const indexRevision = searchesOriginal ? (indexing ? liveRevision : originalIndex.revision) : 0

  // 按批落盘可能比搜索防抖更快。定期刷新命中，完成或暂停后立即查询最终版本。
  useEffect(() => {
    if (!indexing) return
    const timer = window.setInterval(() => setLiveRevision(currentRevision.current), 800)
    return () => window.clearInterval(timer)
  }, [indexing])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.paperflow.searchLibrary(query, scope).then(results => {
        if (!cancelled) setResult({ query, scope, hits: results })
      }).catch(() => {
        if (!cancelled) setResult({ query, scope, hits: null })
      })
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, scope, revision, indexRevision])

  function selectScope(next: LibrarySearchScope): void {
    setScope(next)
    if (
      next === 'original' && !originalIndex.running && !originalIndex.paused && !originalIndex.failed &&
      originalIndex.completed < originalIndex.total
    ) originalIndex.start()
  }

  return (
    <section className="library-cross-hits" aria-label="原文、批注与译文匹配结果">
      <div className="library-cross-filters" role="group" aria-label="内容来源">
        {(Object.keys(filters) as LibrarySearchScope[]).map(key => (
          <button key={key} type="button" aria-pressed={scope === key} onClick={() => selectScope(key)}>
            {filters[key]}
          </button>
        ))}
      </div>
      {(scope === 'original' || originalIndex.running || originalIndex.paused) &&
        <OriginalIndexProgress index={originalIndex} />}
      <p className="library-result-count" role="status">
        {hits === null ? '未能检索，请重新搜索' : !hits ? '正在检索…' :
          `显示 ${hits.length} 条 · ${scope === 'content' ? '每类最多 25 条' : '最多 50 条'}`}
      </p>
      {scope === 'content' && !originalIndex.running && !originalIndex.paused &&
        originalIndex.completed < originalIndex.total && (
          <button type="button" className="library-index-hint" onClick={() => selectScope('original')}>
            在「原文」中检查尚未索引的页面
          </button>
        )}
      {hits?.length ? (
        <ul className="library-cross-hit-list">
          {hits.map((hit, idx) => (
            <li key={hit.annotationId ?? `${hit.documentId}-${hit.pageNumber}-${idx}`}>
              <button type="button" className="library-cross-hit-btn" onClick={() => onJump?.(hit)}>
                <span className="library-cross-hit-meta">
                  <span className={`library-hit-badge library-hit-badge--${hit.source}`}>
                    {hit.source === 'document' ? '文献' : filters[hit.source]}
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
