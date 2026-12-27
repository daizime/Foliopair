import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LibraryDatabase } from '../../src/main/services/database'
import type { AiChatMessageRecord, AnnotationRecord, DocumentRecord } from '../../src/shared/contracts'
import { buildReview, compareExcerpt, evidenceRows, matrixRows, type ResearchBook } from '../../src/shared/research'
import { researchBookSchema } from '../../src/shared/schemas'
import { EvidenceEditor } from '../../src/renderer/src/features/study/EvidenceEditor'
import { Comparison, EvidenceList, Review, SeedPicker, TopicNotes } from '../../src/renderer/src/features/study/ResearchSections'
import {
  fromAnnotation, fromAnswer, newBook, newEntry, readExcerptPages, reviseCard, saveEntry, validateEntry
} from '../../src/renderer/src/features/study/research-tools'

// 原创合成论文、批注和 AI 记录。不发起模型调用，不使用实际文献目录。
function paper(db: LibraryDatabase, hex: string, temporary = false): DocumentRecord {
  const id = hex.repeat(8) + '-4221-4cae-8def-0123456789ab'
  return db.insertDocument({
    id, originalFilename: 'synthetic-' + hex + '.pdf', displayTitle: '合成对照论文 ' + hex,
    storedFilename: id + '.pdf', sha256: hex.repeat(64), byteSize: 1200, pageCount: 5,
    importedAt: '2026-08-30T00:00:00.000Z', isTemporary: temporary
  })
}

function sample(first: string, second: string): ResearchBook {
  const book = newBook()
  book.title = '合成主题'
  book.question = '记录间隔是否一致？'
  book.notes = '独立笔记'
  book.dimensions = ['方法', '结果']
  const accepted = newEntry(first, '方法', 2)
  const pending = newEntry(second, '结果')
  Object.assign(accepted.card, { claim: '间隔为一秒', quote: 'One second', endPage: 3, verdict: 'verified' })
  Object.assign(pending.card, { claim: '未核实的推断', quote: 'Potential effect' })
  return saveEntry(saveEntry(book, accepted), pending)
}

const message: AiChatMessageRecord = {
  id: '合成消息', sessionKey: 'synthetic', role: 'assistant', content: '合成待判断陈述', quoteText: '',
  contextSummary: '', createdAt: '2026-08-30T00:00:00.000Z',
  citations: ['first', 'second'].map((documentId, i) => ({
    refId: 'test' + i, index: i + 1, documentId, documentTitle: '论文' + i, pageNumber: i + 1, blockKey: 'test',
    quoteText: 'Candidate ' + i, sentenceIds: [], rects: []
  }))
}

describe('合成科研主题的持久化、版本冲突与生命周期', () => {
  let directory: string
  let filename: string
  let db: LibraryDatabase
  let a: DocumentRecord
  let b: DocumentRecord
  let initial: ResearchBook

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'foliopair-research-'))
    filename = join(directory, 'synthetic.sqlite')
    db = new LibraryDatabase(filename)
    a = paper(db, 'f')
    b = paper(db, 'a')
    initial = sample(a.id, b.id)
  })
  afterEach(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  test('关闭后重新打开保留矩阵顺序、摘录、笔记和草稿，删除主题不删除 PDF', () => {
    const saved = db.research.save({ ...initial, draft: '合成草稿' })
    expect(saved.revision).toBe(1)
    db.close()
    db = new LibraryDatabase(filename, { fileMustExist: true })
    expect(db.research.load(saved.id)).toEqual(saved)
    expect(db.research.list()).toEqual([{ id: saved.id, title: saved.title, revision: 1 }])
    db.research.remove(saved.id, 1)
    expect(db.research.list()).toEqual([])
    expect(db.listDocuments()).toHaveLength(2)
    db.verifyIntegrity()
  })

  test('并发修改不覆盖新版本，旧版不能再删、导出或作为新主题覆盖', () => {
    const saved = db.research.save(initial)
    const next = db.research.save({ ...saved, notes: '新笔记' })
    expect(() => db.research.save(initial)).toThrow('变化')
    expect(() => db.research.save(saved)).toThrow('变化')
    expect(() => db.research.load(saved.id, saved.revision)).toThrow('变化')
    expect(() => db.research.remove(saved.id, saved.revision)).toThrow('变化')
    expect(db.research.load(saved.id)).toEqual(next)
  })

  test('隐藏回收站证据，在库主题仍可编辑，恢复后保留原来的列顺序和维度', () => {
    const saved = db.research.save(initial)
    db.moveToTrash(a.id)
    const visible = db.research.load(saved.id)
    expect(visible.sources).toEqual(saved.sources.slice(1))
    expect(JSON.stringify(visible)).not.toContain('One second')
    expect(() => db.research.save({ ...visible, dimensions: ['结果'] })).toThrow('回收站')
    const latest = db.research.save({ ...visible, notes: '编辑其他笔记' })
    db.restoreDocument(a.id)
    expect(() => db.research.save(latest)).toThrow('变化')
    expect(db.research.load(saved.id)).toEqual({ ...saved, revision: 4, notes: '编辑其他笔记' })
    db.verifyIntegrity()
  })

  test('两篇文献在回收站时添加新列，反向恢复不改变顺序', () => {
    const c = paper(db, 'c')
    const d = paper(db, 'd')
    const saved = db.research.save({ ...initial, sources: [...initial.sources, { documentId: c.id, cards: [] }] })
    db.moveToTrash(a.id)
    db.moveToTrash(c.id)
    const visible = db.research.load(saved.id)
    const inserted = { documentId: d.id, cards: [] }
    db.research.save({ ...visible, sources: [...visible.sources, inserted] })
    db.restoreDocument(c.id)
    db.restoreDocument(a.id)
    expect(db.research.load(saved.id).sources).toEqual([...saved.sources, inserted])
    db.verifyIntegrity()
  })

  test('永久清除只移除该文献的证据，重置则清空全部主题', () => {
    const saved = db.research.save(initial)
    db.moveToTrash(a.id)
    const hidden = db.research.load(saved.id)
    db.deleteDocument(a.id, true)
    expect(() => db.research.load(saved.id, hidden.revision)).toThrow('变化')
    expect(db.research.load(saved.id).sources).toEqual(initial.sources.slice(1))
    db.resetLibrary()
    expect(db.research.list()).toEqual([])
    db.verifyIntegrity()
  })

  test('拒绝临时、已移除、缺失和越界来源，失败不会部分写回', () => {
    const saved = db.research.save(initial)
    const tmp = paper(db, 'b', true)
    const replaceId = (documentId: string) => ({ ...saved, sources: [{ ...saved.sources[0], documentId }] })
    expect(() => db.research.save(replaceId(tmp.id))).toThrow('正式')
    expect(() => db.research.save(replaceId(crypto.randomUUID()))).toThrow('正式')
    const bad = structuredClone(saved)
    bad.sources[1].cards[0].endPage = 6
    expect(() => db.research.save(bad)).toThrow('页码')
    expect(db.research.load(saved.id)).toEqual(saved)
    db.moveToTrash(a.id)
    expect(() => db.research.save(saved)).toThrow('正式')
  })

  test('唯一来源、条目、合法页码和核验摘录由数据库入口再次校验', () => {
    const source = initial.sources[0]
    const card = source.cards[0]
    for (const invalid of [
      { dimensions: ['方法', '方法', '结果'] }, { dimensions: ['方法'] },
      { sources: [source, source] }, { sources: [source, { ...source, documentId: b.id }] },
      { notes: '非法\0字符' }, { revision: -1 }, { path: 'synthetic' },
      ...[{ page: 0 }, { endPage: 1 }, { endPage: 66 }, { quote: '   ' }, { claim: '  ' }, { verdict: 'auto' },
        { quote: '文'.repeat(64001) }].map(patch => ({ sources: [{ ...source, cards: [{ ...card, ...patch }] }] }))
    ]) expect(researchBookSchema.safeParse({ ...initial, ...invalid }).success).toBe(false)
    expect(validateEntry({ card, documentId: a.id }, a)).toBe('')
    expect(validateEntry({ card, documentId: a.id }, b)).toContain('入库')
    expect(validateEntry({ card: { ...card, endPage: 6 }, documentId: a.id }, a)).toContain('页')
  })
})

test('跨文献 AI 候选摘录保持来源，不用回答冒充原文，修改证据需要重新核验', () => {
  const entry = fromAnswer(message, '待核验内容', '结果', 1)
  expect(entry.documentId).toBe('second')
  expect(entry.card).toMatchObject({ source: 'ai', quote: 'Candidate 1', claim: '待核验内容', page: 2, verdict: 'pending' })
  expect(() => fromAnswer(message, 'x', '结果', 2)).toThrow('引用')
  expect(() => fromAnswer({ ...message, role: 'user' }, 'x', '结果', 0)).toThrow('引用')
  const card = reviseCard(entry.card, { verdict: 'verified' })
  for (const changed of [{ claim: '不同结论' }, { quote: '不同摘录' }, { page: 1 }, { endPage: 3 }]) {
    expect(reviseCard(card, changed).verdict).toBe('pending')
  }
  expect(reviseCard(card, { comment: '增加评注' }).verdict).toBe('verified')
  const book = saveEntry(newBook(), entry)
  const edited = saveEntry(book, { ...entry, card })
  expect(edited.sources[0].cards).toEqual([card])
  expect(book.sources[0].cards[0].verdict).toBe('pending')
})

test('跨页批注保留页序和原文，无框的 AI 页面笔记不预填原文', () => {
  const rects = [{ x: 1, y: 1, width: 5, height: 2 }]
  const annotation: AnnotationRecord = {
    documentId: 'synthetic', id: 'annotation', pageNumber: 2, quoteText: '原文', note: '笔记',
    rects, color: 'yellow', sentenceIds: [], createdAt: '', updatedAt: '',
    additionalPages: [{ pageNumber: 3, rects, sentenceIds: [] }]
  }
  expect(fromAnnotation(annotation, '结果').card).toMatchObject({
    page: 2, endPage: 3, claim: '笔记', quote: '原文', verdict: 'pending', source: 'annotation'
  })
  expect(fromAnnotation({ ...annotation, rects: [] }, '结果').card.quote).toBe('')
})

test('只提取指定页的文本层并清理页面，空文本与不一致可区分', async () => {
  const cleanup = vi.fn()
  const getPage = vi.fn(async (n: number) => ({
    cleanup, getTextContent: async () => ({ items: [{ str: n === 2 ? 'Ａ soft\u00ad' : 'word', hasEOL: true }, { type: 'endMarkedContent' }] })
  }))
  const pdf = { numPages: 5, getPage }
  const controller = new AbortController()
  const text = await readExcerptPages(pdf, 2, 3, controller.signal)
  expect(getPage.mock.calls).toEqual([[2], [3]])
  expect(cleanup).toHaveBeenCalledTimes(2)
  expect(compareExcerpt('A softWord', text)).toBe('match')
  expect(compareExcerpt('A soft World', text)).toBe('different')
  expect(compareExcerpt('A', ' \n')).toBe('empty')
  await expect(readExcerptPages(pdf, 1, 6, controller.signal)).rejects.toThrow('页码')
  controller.abort()
  await expect(readExcerptPages(pdf, 2, 3, controller.signal)).rejects.toThrow()
  expect(getPage).toHaveBeenCalledTimes(2)
  await expect(readExcerptPages({ numPages: 1, getPage: async () => ({
    cleanup, async getTextContent() { throw new Error('合成读取错误') }
  }) }, 1, 1, new AbortController().signal)).rejects.toThrow('合成读取错误')
  expect(cleanup).toHaveBeenCalledTimes(3)
})

test('数值摘录不会把 15 秒、0.5 秒或负数中的局部数字误报成 5 秒', () => {
  for (const text of ['15 seconds', '0.5 seconds', '−5 seconds', '− 5 seconds', '25 seconds']) {
    expect(compareExcerpt('5 seconds', text)).toBe('different')
  }
  expect(compareExcerpt('5 seconds', '15 seconds, then 5 seconds')).toBe('match')
  expect(compareExcerpt('5 seconds', 'Summary. 5 seconds elapsed.')).toBe('match')
  expect(compareExcerpt('measured 5', 'measured 50')).toBe('different')
  expect(compareExcerpt('measured 5', 'measured 5.5')).toBe('different')
  expect(compareExcerpt('measured 5', 'measured 5.')).toBe('match')
  expect(compareExcerpt('12 samples', '1 2 samples')).toBe('different')
})

test('矩阵与证据保留负面记录，综述仅按维度汇总核验通过的陈述和页码', () => {
  const book = sample('first', 'second')
  const titles = new Map([['first', '论文甲'], ['second', '论文乙']])
  const card = book.sources[1].cards[0]
  book.sources[1].cards.push({ ...card, id: crypto.randomUUID(), verdict: 'contradicted', claim: '与原文矛盾' },
    { ...card, id: crypto.randomUUID(), verdict: 'insufficient', claim: '依据不够' })
  const matrix = matrixRows(book, titles)
  expect(matrix[0]).toEqual(['对比维度', '[1] 论文甲', '[2] 论文乙'])
  expect(matrix[1][2]).toBe('未录入')
  expect(matrix[2][2]).toContain('与原文不符')
  expect(evidenceRows(book, titles)).toHaveLength(5)
  const review = buildReview(book, titles)
  expect(review).toContain('间隔为一秒 [1, P.2–3] · 论文甲')
  expect(review).toContain('另有 3 条')
  expect(review).toContain('方法 · [2] 缺少已核验证据。')
  expect(review).toContain('结果 · [1]、[2] 缺少已核验证据。')
  expect(review).not.toMatch(/未核实的推断|与原文矛盾|依据不够/)
})

test('用静态渲染核对工作台入口和标注，不依赖桌面、IPC 或网络', () => {
  const book = sample('first', 'second')
  const titles = new Map([['first', '论文甲'], ['second', '论文乙']])
  const noop = () => {}
  const props = { book, titles, update: noop, edit: noop, chooseSources: noop, read: noop, add: noop }
  const render = renderToStaticMarkup
  const matrix = render(createElement(Comparison, props))
  expect(matrix).toContain('为论文乙添加结果证据')
  expect(matrix).toContain('P.2–3')
  expect(render(createElement(EvidenceList, props))).toContain('定位原文')
  expect(render(createElement(TopicNotes, props))).toContain('引用到末尾')
  expect(render(createElement(Review, { ...props, exportFile: noop }))).toContain('Excel 工作簿')
  const picker = render(createElement(SeedPicker, { ...props, seed: { kind: 'ai', message } }))
  expect(picker.match(/核验这条引用/g)).toHaveLength(2)
  expect(render(createElement(EvidenceEditor, { entry: newEntry('first', '方法'), dimensions: book.dimensions,
    onClose: noop, onSave: async () => {} }))).toContain('读取本地原文并比对')
})
