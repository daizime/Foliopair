import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readZipBuffer } from '../../src/main/services/zip-archive'
import { createTestData, importFixture, launchApp } from './helpers'

async function openCommand(page: Page, name: string): Promise<void> {
  await page.keyboard.press('Control+k')
  const field = page.getByLabel('查找命令和文献')
  await field.fill(name)
  await field.press('Enter')
}

test('科研工作台：两篇合成论文的证据核验、笔记、可编辑综述与工作簿导出', async () => {
  const data = await createTestData()
  const { app, page } = await launchApp(data)
  const failures: string[] = []
  page.on('pageerror', e => failures.push(e.message))
  try {
    await importFixture(app, page, 'valid.pdf')
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant A')
    await importFixture(app, page, 'same-name-b/paper.pdf')
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant B')
    await openCommand(page, '科研工作台')
    const desk = page.getByRole('dialog', { name: '科研工作台', exact: true })
    const button = (name: string) => desk.getByRole('button', { name, exact: true })
    await desk.getByLabel('研究主题名称').fill('合成材料对照')
    await desk.getByLabel('研究问题').fill('第 1 页分别标注了什么版本？')
    await desk.getByRole('button', { name: /＋ valid / }).click()
    await expect(desk).toContainText('已选择 2 / 50 篇')
    await button('对比矩阵').click()
    await button('为valid添加结果证据').click()
    const editor = page.getByRole('dialog', { name: /编辑证据/ })
    const claim = '合成文档的第 1 页标注为 A。'
    await editor.getByLabel('结论或待核验陈述').fill(claim)
    await editor.getByLabel('原文摘录').fill('Selectable text on page 1 - Variant A')
    await editor.getByRole('button', { name: '读取本地原文并比对' }).click()
    await expect(editor.getByRole('status')).toContainText('找到摘录')
    const verdict = editor.getByLabel('人工核验结果')
    await expect(verdict).toHaveValue('pending')
    await verdict.selectOption('verified')
    await editor.getByRole('button', { name: '保存证据', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(desk.getByRole('table')).toContainText(claim)

    await button('主题笔记').click()
    await button('引用到末尾').click()
    await expect(desk.getByLabel(/跨文献笔记/)).toHaveValue(/第 1 页标注为 A/)
    await button('综述与导出').click()
    await button('生成综述提纲').click()
    const draft = desk.getByLabel('可编辑的 Markdown 草稿')
    await expect(draft).toHaveValue(/第 1 页标注为 A/)
    await draft.fill((await draft.inputValue()) + '\n合成补充结论')
    const output = join(data, 'synthetic-research.xlsx')
    // 仅模拟系统保存框。主进程的本地数据库、工作簿生成与落盘均真实执行。
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, output)
    await button('Excel 工作簿').click()
    await expect(desk.getByRole('status').first()).toContainText('已导出')
    const sheets = readZipBuffer(await readFile(output))
    expect(sheets.get('xl/worksheets/sheet1.xml')?.toString()).toContain(claim)
    expect(sheets.get('xl/worksheets/sheet2.xml')?.toString()).toContain('Variant A')
    expect(sheets.get('xl/worksheets/sheet3.xml')?.toString()).toContain('合成补充结论')
    await button('关闭科研工作台').click()
    await openCommand(page, '科研工作台')
    await expect(desk.getByLabel('研究主题名称')).toHaveValue('合成材料对照')
    await button('证据库').click()
    await expect(desk.getByRole('article')).toContainText('已核验')
    await desk.getByRole('button', { name: '定位原文' }).click()
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant A')
    await page.keyboard.press('Alt+ArrowLeft')
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant B')
    await page.keyboard.press('Alt+ArrowRight')
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant A')
    expect(failures).toEqual([])
  } finally {
    // 失败时也能关闭仍带未保存草稿的测试窗口，只在销毁合成库时替代系统确认框。
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1 })
    await app.close()
  }
})

test('离线合成示例、智能集合与文献回收站的撤销和恢复', async () => {
  const { app, page } = await launchApp(await createTestData())
  try {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('体验示例论文').click()
    const demo = page.getByRole('dialog', { name: '离线体验 · 原创合成示例' })
    await demo.getByLabel('搜索示例论文').fill('中位数')
    await expect(demo.locator('.pf-example')).toHaveCount(1)
    await demo.getByLabel('示例笔记').fill('合成临时笔记')
    await expect(demo.locator('.pf-example')).toContainText('已批注')
    await button('关闭离线体验 · 原创合成示例').click()
    await openCommand(page, '体验示例论文')
    await demo.getByLabel('搜索示例论文').fill('中位数')
    await expect(demo.getByLabel('示例笔记')).toHaveValue('')
    await button('关闭离线体验 · 原创合成示例').click()
    expect(await page.evaluate(() => window.paperflow.listDocuments())).toEqual([])

    await importFixture(app, page, 'valid.pdf')
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant A')
    const doc = await page.evaluate(async () => {
      const [item] = await window.paperflow.listDocuments()
      await window.paperflow.createAnnotation({
        documentId: item.id, pageNumber: 1, color: 'yellow', quoteText: 'Variant A',
        note: '合成测试笔记', rects: [], sentenceIds: []
      })
      return item
    })
    await openCommand(page, '智能文献集合')
    const collection = page.getByRole('dialog', { name: '智能文献集合' })
    await collection.getByLabel('含批注').check()
    await collection.getByLabel('集合名称').fill('合成批注集合')
    await button('保存规则').click()
    await expect(collection.locator('.pf-results')).toContainText('1 条批注')
    await button('关闭智能文献集合').click()

    const remove = async () => {
      await page.locator('.library-tree-doc').hover()
      await page.getByTestId('tree-doc-delete-' + doc.id).click()
      await button('确认删除').click()
      await expect(page.locator('.library-tree-doc')).toHaveCount(0)
      await expect(button('撤销')).toBeVisible()
    }
    await remove()
    await button('撤销').click()
    await expect(page.locator('.library-tree-doc')).toHaveCount(1)
    await remove()
    await button('更多文献库操作').click()
    await button('回收站').click()
    const trash = page.getByRole('dialog', { name: '回收站' })
    await expect(trash).toContainText('1 条批注')
    await trash.getByRole('button', { name: '恢复', exact: true }).click()
    await expect(trash).toContainText('回收站为空')
    await button('关闭回收站').click()
    await openCommand(page, '智能文献集合')
    await button('合成批注集合').click()
    await expect(collection.getByLabel('含批注')).toBeChecked()
    await expect(collection.locator('.pf-results')).toContainText('1 条批注')
    expect(await page.evaluate(id => window.paperflow.listAnnotations(id), doc.id)).toMatchObject([{ note: '合成测试笔记' }])
  } finally { await app.close() }
})
