import { expect, test } from 'vitest'
import { buildResearchExport } from '../../src/main/services/research-export'
import { readZipBuffer } from '../../src/main/services/zip-archive'
import { newBook, newEntry, saveEntry } from '../../src/renderer/src/features/study/research-tools'

// 所有单元格来自合成文本，覆盖中文、换行、公式样式、标记字符与 UTF-16 边界。
function synthetic() {
  const entry = newEntry(crypto.randomUUID(), '结果', 3)
  entry.card.claim = '=1+2, "合成"'
  entry.card.quote = '甲 | 乙 <图> & 数据 _x000A_'
  entry.card.comment = '第二行\n另一个段落'
  const book = saveEntry(newBook(), entry)
  book.notes = '合成笔记'
  book.question = '合成问题'
  const titles = new Map([[entry.documentId, '合成文献 A&B']])
  return { entry, book, titles }
}

test('CSV 矩阵保护公式样式输入，同时保留逗号、换行和双引号', () => {
  const { book, titles, entry } = synthetic()
  const csv = () => buildResearchExport(book, titles, 'csv').toString('utf8')
  expect(csv()).toMatch(/^\ufeff"对比维度","\[1\] 合成文献 A&B"\r\n/)
  expect(csv()).toContain(`"'=1+2, ""合成"" · P.3 · 待核验"`)
  for (const prefix of [' =', '\t+', '\r\n-', '\u200b@', '＝']) {
    entry.card.claim = prefix + '示例'
    expect(csv()).toContain(`"'${prefix}示例`)
  }
  entry.card.claim = '正常\n换行'
  expect(csv()).toContain('"正常\n换行 · P.3 · 待核验"')
})

test('Markdown 仍可编辑，区分生成提纲和标明状态的证据明细，不把未经确认的陈述写入结论', () => {
  const { book, titles } = synthetic()
  const md = buildResearchExport(book, titles, 'md').toString('utf8')
  expect(md.split('## 主题笔记')[0]).not.toContain('=1')
  expect(md).toContain('合成笔记')
  expect(md).toContain('待核验')
  expect(md).toContain('甲 \\| 乙 \\<图\\> \\& 数据')
  book.draft = '# 自拟标题\n\n**合成修订**'
  expect(buildResearchExport(book, titles, 'md').toString('utf8')).toMatch(/^# 自拟标题\n\n\*\*合成修订\*\*/)
})

test('XLSX 三张可编辑工作表有引用、冻结窗格和文本单元格，长摘录跨行不破坏代理对', () => {
  const { book, titles, entry } = synthetic()
  entry.card.quote = '甲'.repeat(31999) + '📖' + entry.card.quote + '文'.repeat(31050) + '终'
  book.draft = '合成多行内容\n'.repeat(550) + '末行'
  const zip = readZipBuffer(buildResearchExport(book, titles, 'xlsx'))
  expect(zip.size).toBe(8)
  const inventory = zip.get('xl/workbook.xml')!.toString()
  for (const name of ['对比矩阵', '证据库', '主题笔记']) expect(inventory).toContain('name="' + name + '"')
  const [matrix, evidence, notes] = [1, 2, 3].map(i => zip.get('xl/worksheets/sheet' + i + '.xml')!.toString())
  for (const xml of [matrix, evidence, notes]) {
    expect(xml).toContain('state="frozen"')
    expect(xml).toContain('t="inlineStr"')
    expect(xml).not.toMatch(/<f[ >]|\ufffd/)
  }
  expect(matrix).toContain('=1+2, &quot;合成&quot;')
  expect(evidence).toContain('r="E3"')
  expect(evidence).toContain('📖甲 | 乙 &lt;图&gt; &amp; 数据 _x005F_x000A_')
  expect(evidence).toContain('终</t>')
  expect(notes).toContain('合成笔记')
  expect(notes).toContain('合成问题')
  expect(notes.match(/合成多行内容/g)).toHaveLength(550)
  expect(notes).toContain('r="B7"')
  expect(notes).toContain('末行')
})

test('仅笔记的空主题合法，超过 Z 列使用 Excel 列序号', () => {
  const book = newBook()
  const sheet = () => readZipBuffer(buildResearchExport(book, new Map(), 'xlsx')).get('xl/worksheets/sheet1.xml')!.toString()
  expect(sheet()).not.toContain('min="2" max="1"')
  book.sources = Array.from({ length: 50 }, () => ({ documentId: crypto.randomUUID(), cards: [] }))
  expect(sheet()).toContain('r="AY1"')
})
