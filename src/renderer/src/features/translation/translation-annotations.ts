import type { AnnotationRecord } from '../../../../shared/contracts'
import type { PageLayoutResult } from '../reader/layout-analysis'
import { hitTestPageSentence, matchSelectionRegionsToSentences } from './sentence-alignment'

export interface ResolvedPageAnnotation {
  annotation: AnnotationRecord
  sentenceIds: readonly string[]
  sentenceIdSet: ReadonlySet<string>
}

export function resolveAnnotationSentenceIds(
  annotation: AnnotationRecord,
  layout: PageLayoutResult
): string[] {
  const validSentenceIds = new Set(layout.sentences.map(sentence => sentence.id))
  const direct = annotation.sentenceIds.filter(id => validSentenceIds.has(id))
  if (direct.length > 0) return direct

  if (annotation.rects.length === 0) return []
  const singlePageLayouts = new Map<number, PageLayoutResult>([[layout.pageNumber, layout]])
  const recovered = matchSelectionRegionsToSentences(
    singlePageLayouts,
    annotation.rects.map(rect => ({ pageNumber: layout.pageNumber, rect })),
    annotation.quoteText
  )
  if (recovered && recovered.sentenceIds.length > 0) {
    const matched = recovered.sentenceIds.filter(id => validSentenceIds.has(id))
    if (matched.length > 0) return matched
  }

  const firstRect = annotation.rects[0]
  const hit = hitTestPageSentence(
    layout,
    { x: firstRect.x + firstRect.width / 2, y: firstRect.y + firstRect.height / 2 },
    18
  )
  return hit && validSentenceIds.has(hit.sentence.id) ? [hit.sentence.id] : []
}

export function resolvePageAnnotations(
  annotations: readonly AnnotationRecord[] | undefined,
  layout: PageLayoutResult
): ResolvedPageAnnotation[] {
  if (!annotations || annotations.length === 0) return []
  const resolved: ResolvedPageAnnotation[] = []
  for (const annotation of annotations) {
    const sentenceIds = resolveAnnotationSentenceIds(annotation, layout)
    if (sentenceIds.length === 0) continue
    resolved.push({
      annotation,
      sentenceIds,
      sentenceIdSet: new Set(sentenceIds)
    })
  }
  return resolved
}

export function listAnnotationsForSentenceIds(
  sentenceIds: readonly string[],
  resolvedAnnotations: readonly ResolvedPageAnnotation[]
): ResolvedPageAnnotation[] {
  if (sentenceIds.length === 0 || resolvedAnnotations.length === 0) return []
  const matches: Array<{ entry: ResolvedPageAnnotation; index: number }> = []
  for (let i = 0; i < resolvedAnnotations.length; i += 1) {
    const entry = resolvedAnnotations[i]
    if (sentenceIds.some(id => entry.sentenceIdSet.has(id))) {
      matches.push({ entry, index: i })
    }
  }
  matches.sort((a, b) => {
    const spanDiff = a.entry.sentenceIds.length - b.entry.sentenceIds.length
    if (spanDiff !== 0) return spanDiff
    const updatedDiff = b.entry.annotation.updatedAt.localeCompare(a.entry.annotation.updatedAt)
    if (updatedDiff !== 0) return updatedDiff
    return b.index - a.index
  })
  return matches.map(item => item.entry)
}

export function pickAnnotationForSentenceIds(
  sentenceIds: readonly string[],
  resolvedAnnotations: readonly ResolvedPageAnnotation[],
  activeEditingAnnotationId?: string | null
): AnnotationRecord | null {
  const candidates = listAnnotationsForSentenceIds(sentenceIds, resolvedAnnotations)
  if (candidates.length === 0) return null
  if (candidates.length === 1 || !activeEditingAnnotationId) {
    return candidates[0].annotation
  }
  const currentIdx = candidates.findIndex(item => item.annotation.id === activeEditingAnnotationId)
  if (currentIdx === -1) return candidates[0].annotation
  return candidates[(currentIdx + 1) % candidates.length].annotation
}
