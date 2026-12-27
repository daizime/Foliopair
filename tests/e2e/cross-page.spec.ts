import { expect, test, type Page } from '@playwright/test'
import { createTestData, importFixture, launchApp } from './helpers'

// valid.pdf 是项目合成的三页 PDF。把分页处移进视口，避免依赖尚未挂载的文字层。
async function showPageBoundary(page: Page): Promise<void> {
  const footer = page.locator('.pdf-page[data-page-number="1"] .textLayer span')
    .filter({ hasText: 'generated for PaperFlow tests.' }).first()
  await expect(footer).toBeVisible({ timeout: 30000 })
  await footer.evaluate(node => node.scrollIntoView({ block: 'center' }))
  await expect(page.locator('.pdf-page[data-page-number="2"] .textLayer'))
    .toContainText('Selectable text on page 2', { timeout: 15000 })
}

async function expectBothHighlights(page: Page, id: string, color: 'yellow' | 'green'): Promise<void> {
  for (const number of [1, 2]) {
    const highlight = page.locator(
      `.pdf-page[data-page-number="${number}"] .pdf-annotation-highlight--${color}[data-annotation-id="${id}"]`
    )
    await expect(highlight.first()).toBeVisible()
  }
}

test('跨页反选原文只保存一条批注，重启后两页共用同一条笔记、改色与删除', async () => {
  const dir = await createTestData()
  let running = await launchApp(dir, { deviceScaleFactor: 1 })
  try {
    const { app, page } = running
    await importFixture(app, page, 'valid.pdf')
    await showPageBoundary(page)
    // 仅读取字符的屏幕坐标。反向跨页选区由 Chromium 的鼠标事件产生。
    const points = await page.evaluate(() => {
      const locate = (number: number, phrase: string): Text => {
        const layer = document.querySelector(`.pdf-page[data-page-number="${number}"] .textLayer`)!
        const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node instanceof Text && node.data.includes(phrase)) return node
        }
        throw new Error('合成文字层缺少选区端点 ' + phrase)
      }
      const start = locate(1, 'generated for PaperFlow tests.')
      const end = locate(2, 'Selectable text on page 2')
      const glyph = (node: Text, offset: number, fraction: number) => {
        const range = document.createRange()
        range.setStart(node, offset)
        range.setEnd(node, offset + 1)
        const box = range.getBoundingClientRect()
        return { x: box.x + box.width * fraction, y: box.y + box.height / 2 }
      }
      const ends = () => ({
        start: glyph(start, start.data.indexOf('generated'), 0.16),
        end: glyph(end, end.data.indexOf('page 2') + 'page '.length, 0.84)
      })
      const scroller = start.parentElement!.closest<HTMLElement>('.pdf-scroll')!
      const { start: a, end: b } = ends()
      const bounds = scroller.getBoundingClientRect()
      scroller.scrollTop += (a.y + b.y - bounds.top - bounds.bottom) / 2
      return ends()
    })
    await page.mouse.move(points.end.x, points.end.y)
    await page.mouse.down()
    await page.mouse.move(points.start.x, points.start.y, { steps: 24 })
    await page.mouse.up()
    const selected = await page.evaluate(() => window.getSelection()!.toString().replace(/\s+/g, ' ').trim())
    expect(selected).toMatch(/^generated for PaperFlow tests\..*Selectable text on page 2$/)
    await page.getByRole('button', { name: '黄色高亮', exact: true }).click()
    const editor = page.getByTestId('annotation-note-editor')
    await editor.locator('.study-annotation-tag').click()
    await page.keyboard.press('h')
    const note = '合成跨页批注'
    await page.getByLabel('批注笔记输入框', { exact: true }).fill(note)
    await page.getByRole('button', { name: '保存批注', exact: true }).click()
    const annotations = () => running.page.evaluate(async () => {
      const [doc] = await window.paperflow.listDocuments()
      return window.paperflow.listAnnotations(doc.id)
    })
    await expect.poll(annotations).toMatchObject([{ pageNumber: 1, quoteText: selected, note, additionalPages: [{ pageNumber: 2 }] }])
    const [saved] = await annotations()
    expect(saved.rects.length).toBeGreaterThan(0)
    expect(saved.additionalPages![0].rects.length).toBeGreaterThan(0)
    // PDF 坐标原点在左下角，第一页页尾与第二页页首不可复用同一组矩形。
    expect(Math.max(...saved.rects.map(r => r.y))).toBeLessThan(220)
    expect(Math.min(...saved.additionalPages![0].rects.map(r => r.y))).toBeGreaterThan(650)
    await expectBothHighlights(page, saved.id, 'yellow')
    // 保存后关闭跨页编辑器，再按快速高亮也不能留下单页副本。
    await expect(editor).toHaveCount(0)
    await page.keyboard.press('h')
    expect(await annotations()).toEqual([saved])

    await app.close()
    running = await launchApp(dir, { deviceScaleFactor: 1 })
    const reopened = running.page
    await showPageBoundary(reopened)
    expect(await annotations()).toEqual([saved])
    await expectBothHighlights(reopened, saved.id, 'yellow')
    await reopened.getByRole('button', { name: '批注与笔记', exact: true }).click()
    const card = reopened.locator('.study-annotation-card')
    await expect(card).toHaveCount(1)
    await expect(card).toContainText(note)
    await card.locator('.study-color-dot--green').click()
    await expectBothHighlights(reopened, saved.id, 'green')
    await card.getByRole('button', { name: '删除', exact: true }).click()
    await expect(card).toHaveCount(0)
    await expect(reopened.locator('.pdf-annotation-highlight')).toHaveCount(0)
    expect(await annotations()).toEqual([])
  } finally {
    await running.app.close()
  }
})
