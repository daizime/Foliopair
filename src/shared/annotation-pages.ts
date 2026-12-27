import type { AnnotationRecord } from './contracts'

/** 一条逻辑批注的各页投影共享 id，编辑和删除只针对原记录。 */
export function annotationsByPage(records: readonly AnnotationRecord[]): Map<number, AnnotationRecord[]> {
  const pages = new Map<number, AnnotationRecord[]>()
  function add(item: AnnotationRecord): void {
    const list = pages.get(item.pageNumber)
    if (list) list.push(item)
    else pages.set(item.pageNumber, [item])
  }
  for (const item of records) {
    add(item)
    for (const part of item.additionalPages ?? []) {
      add({ ...item, ...part, additionalPages: undefined })
    }
  }
  return pages
}

export function annotationPageLabel(item: Pick<AnnotationRecord, 'pageNumber' | 'additionalPages'>): string {
  const ranges: string[] = []
  let first = item.pageNumber
  let last = first
  const range = (): string => first === last ? String(first) : `${first}–${last}`
  for (const { pageNumber } of item.additionalPages ?? []) {
    if (pageNumber !== last + 1) {
      ranges.push(range())
      first = pageNumber
    }
    last = pageNumber
  }
  return `第 ${[...ranges, range()].join('、')} 页`
}
