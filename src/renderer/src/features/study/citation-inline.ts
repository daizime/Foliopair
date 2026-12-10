import type { AiMessageCitation } from '../../../../shared/contracts'
import { normalizeMatchText, scoreQuoteMatch } from '../../../../shared/rag-tokens'
import { splitTextWithPageReferences } from './page-references'

function scoreCandidateQuote(innerText: string, candidate: AiMessageCitation): number {
  const direct = scoreQuoteMatch(innerText, candidate.quoteText)
  if (candidate.matchedQuotes && candidate.matchedQuotes.length > 0) {
    const innerNorm = normalizeMatchText(innerText)
    for (const mq of candidate.matchedQuotes) {
      if (normalizeMatchText(mq) === innerNorm) {
        return 1
      }
      const mqScore = scoreQuoteMatch(innerText, mq)
      if (mqScore > direct) {
        return mqScore
      }
    }
  }
  return direct
}

export type InlineCitationSegment =
  | { kind: 'text'; value: string }
  | { kind: 'page-ref'; label: string; pageNumber: number }
  | { kind: 'citation'; refId: string; displayLabel: string; citation: AiMessageCitation }
  | { kind: 'quote'; openQuote: string; innerText: string; closeQuote: string; citation: AiMessageCitation }

export function hasExplicitRefMarkers(fullText: string): boolean {
  return /\[R\d+/i.test(fullText)
}

/**
 * 归一化模型在双引号直引外侧或内部添加的加粗/斜体标记，使引号与紧随其后的 [R#]/[#] 保持连续，
 * 以便 Markdown 渲染与行内引用吸收逻辑同时生效（不触碰无引号的加粗参考文本，如 `**共用这一结构**[R1]`）。
 */
export function normalizeInlineQuoteMarkers(text: string): string {
  if (!text) return text
  return text
    .replace(
      /(\*\*|__)(“[^”\n]{2,600}”|"[^"\n]{2,600}")\1([ \t]*\[(?:R?\d+(?:\s*[,，、;]\s*R?\d+)*)\])/gi,
      '$1$2$3$1'
    )
    .replace(
      /(?<!\*)\*(“[^”\n]{2,600}”|"[^"\n]{2,600}")\*(?!\*)([ \t]*\[(?:R?\d+(?:\s*[,，、;]\s*R?\d+)*)\])/gi,
      '*$1$2*'
    )
    .replace(
      /(“|")(\*\*|__)([^*"”\n]{2,600})\2(”|")([ \t]*\[(?:R?\d+(?:\s*[,，、;]\s*R?\d+)*)\])/gi,
      '$2$1$3$4$5$2'
    )
}

function appendPlainWithPageLinks(out: InlineCitationSegment[], raw: string): void {
  if (!raw) return
  const pageParts = splitTextWithPageReferences(raw)
  if (pageParts.length === 0) {
    out.push({ kind: 'text', value: raw })
    return
  }
  for (const part of pageParts) {
    out.push(part)
  }
}

function findBareQuoteMatch(
  innerText: string,
  citations: readonly AiMessageCitation[]
): { citation: AiMessageCitation; score: number } | null {
  let matchedCitation: AiMessageCitation | null = null
  let bestScore = 0
  for (const candidate of citations) {
    const score = scoreCandidateQuote(innerText, candidate)
    if (score > bestScore) {
      bestScore = score
      matchedCitation = candidate
    }
  }
  if (matchedCitation && bestScore >= 0.52) {
    return { citation: matchedCitation, score: bestScore }
  }
  return null
}

/**
 * 解析 AI 回复文本中的双引号直接引用（"..."[R#] / “...”[R#] / 裸双引号）与独立参考标记（[R1] / [1]）以及页码跳转（P.3 / 第 3 页）。
 * 紧跟在双引号后的 [R#]/[#] 会被吸收到 quote 片段中，不产生冗余尾部 ↖ 图标；仅独立标记生成 citation（↖）。
 */
export function parseInlineCitationsAndQuotes(
  text: string,
  citations: readonly AiMessageCitation[] = [],
  options?: { allowNumericFallback?: boolean }
): InlineCitationSegment[] {
  if (!text) return []
  if (citations.length === 0) {
    const plain: InlineCitationSegment[] = []
    appendPlainWithPageLinks(plain, text)
    return plain
  }

  const byRefId = new Map<string, AiMessageCitation>()
  const byIndex = new Map<number, AiMessageCitation>()
  for (const citation of citations) {
    byRefId.set(citation.refId.toUpperCase(), citation)
    if (citation.index > 0) {
      byIndex.set(citation.index, citation)
    }
  }

  const allowNumeric = options?.allowNumericFallback ?? !hasExplicitRefMarkers(text)
  const tokenRe = allowNumeric
    ? /(?:"(?<beq1>[^"\n]{2,600})"|“(?<beq2>[^”\n]{2,600})”)[ \t]*\[R(?<beNums>\d+(?:\s*[,，、;]\s*R?\d+)*)\]|(?:"(?<bnq1>[^"\n]{2,600})"|“(?<bnq2>[^”\n]{2,600})”)[ \t]*\[(?<bnNums>\d+(?:\s*[,，、;]\s*\d+)*)\]|(?:"(?<bq1>[^"\n]{2,600})"|“(?<bq2>[^”\n]{2,600})”)|\[R(?<seNums>\d+(?:\s*[,，、;]\s*R?\d+)*)\]|\[(?<snNums>\d+(?:\s*[,，、;]\s*\d+)*)\]/gi
    : /(?:"(?<beq1>[^"\n]{2,600})"|“(?<beq2>[^”\n]{2,600})”)[ \t]*\[R(?<beNums>\d+(?:\s*[,，、;]\s*R?\d+)*)\]|(?:"(?<bq1>[^"\n]{2,600})"|“(?<bq2>[^”\n]{2,600})”)|\[R(?<seNums>\d+(?:\s*[,，、;]\s*R?\d+)*)\]/gi

  const out: InlineCitationSegment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  const emitCitationList = (items: readonly AiMessageCitation[]): void => {
    for (const item of items) {
      out.push({
        kind: 'citation',
        refId: item.refId,
        displayLabel: item.index > 0 ? String(item.index) : item.refId,
        citation: item
      })
    }
  }

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      appendPlainWithPageLinks(out, text.slice(lastIndex, match.index))
    }

    const g = match.groups ?? {}

    if (g.beNums !== undefined) {
      const innerText = g.beq1 ?? g.beq2 ?? ''
      const openQuote = g.beq1 !== undefined ? '"' : '“'
      const closeQuote = g.beq1 !== undefined ? '"' : '”'
      const nums = g.beNums.match(/\d+/g) ?? []
      const resolved = nums
        .map(raw => byRefId.get(`R${raw}`))
        .filter((item): item is AiMessageCitation => Boolean(item))
      if (resolved.length > 0 && resolved.length === nums.length) {
        out.push({
          kind: 'quote',
          openQuote,
          innerText,
          closeQuote,
          citation: resolved[0]
        })
        if (resolved.length > 1) {
          emitCitationList(resolved.slice(1))
        }
      } else {
        const bareHit = findBareQuoteMatch(innerText, citations)
        if (bareHit) {
          out.push({
            kind: 'quote',
            openQuote,
            innerText,
            closeQuote,
            citation: bareHit.citation
          })
        } else {
          appendPlainWithPageLinks(out, `${openQuote}${innerText}${closeQuote}`)
        }
        const quoteLen = openQuote.length + innerText.length + closeQuote.length
        appendPlainWithPageLinks(out, match[0].slice(quoteLen))
      }
    } else if (g.bnNums !== undefined) {
      const innerText = g.bnq1 ?? g.bnq2 ?? ''
      const openQuote = g.bnq1 !== undefined ? '"' : '“'
      const closeQuote = g.bnq1 !== undefined ? '"' : '”'
      const nums = (g.bnNums.match(/\d+/g) ?? []).map(n => Number.parseInt(n, 10))
      const resolved = nums
        .map(n => byIndex.get(n))
        .filter((item): item is AiMessageCitation => Boolean(item))
      if (resolved.length > 0 && resolved.length === nums.length) {
        out.push({
          kind: 'quote',
          openQuote,
          innerText,
          closeQuote,
          citation: resolved[0]
        })
        if (resolved.length > 1) {
          emitCitationList(resolved.slice(1))
        }
      } else {
        const bareHit = findBareQuoteMatch(innerText, citations)
        if (bareHit) {
          out.push({
            kind: 'quote',
            openQuote,
            innerText,
            closeQuote,
            citation: bareHit.citation
          })
        } else {
          appendPlainWithPageLinks(out, `${openQuote}${innerText}${closeQuote}`)
        }
        const quoteLen = openQuote.length + innerText.length + closeQuote.length
        appendPlainWithPageLinks(out, match[0].slice(quoteLen))
      }
    } else if (g.bq1 !== undefined || g.bq2 !== undefined) {
      const innerText = g.bq1 ?? g.bq2 ?? ''
      const openQuote = g.bq1 !== undefined ? '"' : '“'
      const closeQuote = g.bq1 !== undefined ? '"' : '”'
      const bareHit = findBareQuoteMatch(innerText, citations)
      if (bareHit) {
        out.push({
          kind: 'quote',
          openQuote,
          innerText,
          closeQuote,
          citation: bareHit.citation
        })
      } else {
        appendPlainWithPageLinks(out, match[0])
      }
    } else if (g.seNums !== undefined) {
      const nums = g.seNums.match(/\d+/g) ?? []
      const resolved = nums
        .map(raw => byRefId.get(`R${raw}`))
        .filter((item): item is AiMessageCitation => Boolean(item))
      if (resolved.length > 0 && resolved.length === nums.length) {
        emitCitationList(resolved)
      } else {
        appendPlainWithPageLinks(out, match[0])
      }
    } else if (g.snNums !== undefined) {
      const nums = (g.snNums.match(/\d+/g) ?? []).map(n => Number.parseInt(n, 10))
      const resolved = nums
        .map(n => byIndex.get(n))
        .filter((item): item is AiMessageCitation => Boolean(item))
      if (resolved.length > 0 && resolved.length === nums.length) {
        emitCitationList(resolved)
      } else {
        appendPlainWithPageLinks(out, match[0])
      }
    }

    lastIndex = tokenRe.lastIndex
  }

  if (lastIndex < text.length) {
    appendPlainWithPageLinks(out, text.slice(lastIndex))
  }

  return out
}
