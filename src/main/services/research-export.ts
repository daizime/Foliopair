import {
  buildReview, evidenceRows, matrixRows, plainMarkdown, type ResearchBook, type ResearchFormat, type Titles
} from '../../shared/research'
import { createZipBuffer } from './zip-archive'

function csvField(value: string) {
  // 即使引号包围，电子表格也可能执行公式。忽略开头的空白与不可见字符。
  const safe = /^[\s\p{Cf}]*[=+@-]/u.test(value.normalize('NFKC')) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

function table(rows: string[][]) {
  const line = (row: string[]) => '| ' + row.map(plainMarkdown).join(' | ') + ' |'
  return [line(rows[0]), '| ' + rows[0].map(() => '---').join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n')
}

function xml(value: string) {
  return value.replace(/[\ufffe\uffff]/gu, '\ufffd').replace(/_x([0-9a-f]{4})_/gi, '_x005F_x$1_')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\r', '&#13;')
}

function column(n: number): string {
  return n <= 26 ? String.fromCharCode(64 + n) : column(Math.floor((n - 1) / 26)) + column((n - 1) % 26 + 1)
}

// 每个单元格最多 32767 个 UTF-16 单元。超长摘录延续到下一行，不在代理对中间切断。
function segments(value: string): string[] {
  const result: string[] = []
  for (let start = 0; start < value.length;) {
    let end = Math.min(value.length, start + 32000)
    // Excel 每格最多保留 253 个换行。按行和字数中先达到的上限拆分。
    let breaks = 0
    for (let i = start; i < end; i++) {
      if (value[i] === '\n' && ++breaks > 250) { end = i; break }
    }
    if (end < value.length && /[\ud800-\udbff]/.test(value[end - 1])) end--
    result.push(value.slice(start, end))
    start = end
  }
  return result.length ? result : ['']
}

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pack = 'http://schemas.openxmlformats.org/package/2006/relationships'
const prefix = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

function sheet(rows: string[][]) {
  let sequence = 0
  const data = rows.map(row => {
    const cells = row.map(segments)
    return Array.from({ length: Math.max(...cells.map(parts => parts.length)) }, (_, index) => {
      const n = ++sequence
      const contents = cells.map((parts, i) =>
        '<c r="' + column(i + 1) + n + '" t="inlineStr" s="' + (n === 1 ? 1 : 0) + '"><is><t xml:space="preserve">' +
        xml(parts[index] ?? '') + '</t></is></c>').join('')
      return '<row r="' + n + '">' + contents + '</row>'
    }).join('')
  }).join('')
  return '<worksheet xmlns="' + main + '"><sheetViews><sheetView workbookViewId="0">' +
    '<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' +
    '<cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="' + Math.max(rows[0].length, 2) +
    '" width="44" customWidth="1"/></cols><sheetData>' + data + '</sheetData></worksheet>'
}

function workbook(sheets: Array<[string, string[][]]>) {
  const entry = (name: string, content: string) => ({ name, data: Buffer.from(prefix + content, 'utf8') })
  const relation = (id: string, type: string, path: string) =>
    '<Relationship Id="' + id + '" Type="' + rel + '/' + type + '" Target="' + path + '"/>'
  const relationships = (body: string) => '<Relationships xmlns="' + pack + '">' + body + '</Relationships>'
  const override = (path: string, kind: string) => '<Override PartName="/xl/' + path +
    '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + kind + '+xml"/>'
  const styles = '<styleSheet xmlns="' + main + '"><fonts count="2"><font><sz val="11"/></font><font><b/><sz val="11"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="2">' + [0, 1].map(i => '<xf numFmtId="0" fontId="' + i +
      '" fillId="0" borderId="0" xfId="0" applyAlignment="1" applyFont="1"><alignment vertical="top" wrapText="1"/></xf>').join('') +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  return createZipBuffer([
    entry('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      override('workbook.xml', 'sheet.main') + override('styles.xml', 'styles') +
      sheets.map((_, i) => override('worksheets/sheet' + (i + 1) + '.xml', 'worksheet')).join('') + '</Types>'),
    entry('_rels/.rels', relationships(relation('rId1', 'officeDocument', 'xl/workbook.xml'))),
    entry('xl/workbook.xml', '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
      sheets.map(([name], i) => '<sheet name="' + xml(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') +
      '</sheets></workbook>'),
    entry('xl/_rels/workbook.xml.rels', relationships(
      sheets.map((_, i) => relation('rId' + (i + 1), 'worksheet', 'worksheets/sheet' + (i + 1) + '.xml')).join('') +
      relation('rStyles', 'styles', 'styles.xml'))),
    entry('xl/styles.xml', styles),
    ...sheets.map(([, rows], i) => entry('xl/worksheets/sheet' + (i + 1) + '.xml', sheet(rows)))
  ])
}

export function buildResearchExport(book: ResearchBook, titles: Titles, format: ResearchFormat): Buffer {
  const matrix = matrixRows(book, titles)
  if (format === 'csv') return Buffer.from('\ufeff' + matrix.map(row => row.map(csvField).join(',')).join('\r\n'))
  const evidence = evidenceRows(book, titles)
  const draft = book.draft || buildReview(book, titles)
  if (format === 'xlsx') return workbook([
    ['对比矩阵', matrix], ['证据库', evidence],
    ['主题笔记', [['项目', '内容'], ['主题', book.title], ['问题', book.question], ['笔记', book.notes],
      ['综述', draft]]]
  ])
  return Buffer.from([draft, '## 主题笔记', book.notes, '## 对比矩阵（含待核验记录）', table(matrix),
    '## 证据明细', table(evidence)].join('\n\n'), 'utf8')
}
