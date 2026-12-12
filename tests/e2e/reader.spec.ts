import { test, expect, type Page } from '@playwright/test'
import { createTestData, importFixture, launchApp } from './helpers'
async function waitForPage(page: Page, number: number): Promise<void> {
  await expect(page.locator('.pdf-page[data-page-number="' + number + '"]')).toHaveAttribute('data-rendered', 'true', { timeout: 30000 })
}
test('T03 真实多页Canvas、Worker、文字选取复制、缩放与关闭恢复', async () => {
  const data = await createTestData()
  let running = await launchApp(data)
  const failures: string[] = []
  running.page.on('pageerror', error => failures.push(error.message))
  running.page.on('console', message => { if (/fake worker/i.test(message.text())) failures.push(message.text()) })
  try {
    const { app, page } = running
    await importFixture(app, page, 'valid.pdf')
    await page.getByRole('button', { name: '切换文献库侧边栏', exact: true }).click()
    await waitForPage(page, 1)
    await page.getByRole('button', { name: '适合宽度', exact: true }).click()
    await waitForPage(page, 1)
    await expect(page.locator('.pdf-page')).toHaveCount(3)
    expect(page.workers().some(worker => /pdf.worker.*\.mjs/.test(worker.url()) && worker.url().startsWith('app://bundle/'))).toBe(true)
    await expect.poll(() => page.locator('.pdf-page canvas').count()).toBeLessThan(3)
    const pixels = await page.locator('.pdf-page[data-page-number="1"] canvas').evaluate(canvas => {
      const element = canvas as HTMLCanvasElement
      const context = element.getContext('2d')!
      const image = context.getImageData(0, 0, element.width, element.height).data
      let ink = 0
      for (let index = 0; index < image.length; index += 64) if (image[index] < 180 && image[index + 3] > 0) ink++
      return { ink, width: element.width, cssWidth: element.getBoundingClientRect().width, dpr: devicePixelRatio }
    })
    expect(pixels.ink).toBeGreaterThan(100)
    expect(pixels.width / pixels.cssWidth).toBeGreaterThanOrEqual(Math.max(2, Math.min(pixels.dpr, 2)) - 0.05)
    const text = page.locator('.pdf-page[data-page-number="1"] .textLayer span').filter({ hasText: 'Selectable text on page 1' }).first()
    await expect(text).toHaveCount(1)
    await text.scrollIntoViewIfNeeded()
    const box = (await text.boundingBox())!
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 20 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim() ?? '')).toContain('Selectable')
    await page.keyboard.press('Control+C')
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('Selectable')
    const originalZoom = await page.getByTestId('zoom-level').innerText()
    await page.getByRole('button', { name: '放大', exact: true }).click()
    await expect(page.getByTestId('zoom-level')).not.toHaveText(originalZoom)
    await waitForPage(page, 1)
    const alignment = await page.locator('.pdf-page[data-page-number="1"]').evaluate(element => {
      const canvas = element.querySelector('canvas')!.getBoundingClientRect()
      const text = element.querySelector('.textLayer')!.getBoundingClientRect()
      return { x: Math.abs(canvas.x-text.x), y: Math.abs(canvas.y-text.y), width: Math.abs(canvas.width-text.width), height: Math.abs(canvas.height-text.height) }
    })
    for (const distance of Object.values(alignment)) expect(distance).toBeLessThan(2)
    await page.getByRole('button', { name: '下一页', exact: true }).click()
    await expect(page.getByRole('spinbutton', { name: '当前页码' })).toHaveValue('2')
    await waitForPage(page, 2)
    await page.getByRole('group', { name: '视图模式', exact: true }).getByRole('button', { name: '双栏', exact: true }).click()
    await expect(page.locator('.translation-page[data-page-number="2"]')).toHaveAttribute('data-analyzed', 'true', {
      timeout: 30000
    })
    const scrollBox = (await page.getByLabel('PDF 阅读区域', { exact: true }).boundingBox())!
    await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + scrollBox.height / 2)
    await page.mouse.wheel(0, scrollBox.height * 3)
    await expect(page.getByRole('spinbutton', { name: '当前页码' })).toHaveValue('3')
    await expect.poll(async () => {
      const positions = await page.evaluate(() => ({
        left: document.querySelector('.pdf-scroll')?.scrollTop ?? -1,
        right: document.querySelector('.translation-scroll')?.scrollTop ?? -1
      }))
      return positions.right > 100 ? Math.abs(positions.left - positions.right) : 999
    }).toBeLessThanOrEqual(2)
    await page.getByRole('spinbutton', { name: '当前页码' }).fill('3')
    await page.getByRole('spinbutton', { name: '当前页码' }).press('Enter')
    await waitForPage(page, 3)
    const expectedZoom = await page.getByTestId('zoom-level').innerText()
    // 不等待450ms防抖；窗口关闭握手必须刷新最后状态。
    await app.close()
    running = await launchApp(data)
    await expect(running.page.locator('.document-item')).toHaveCount(1)
    await expect(running.page.getByRole('spinbutton', { name: '当前页码' })).toHaveValue('3')
    await expect(running.page.getByTestId('zoom-level')).toHaveText(expectedZoom)
    await waitForPage(running.page, 3)
    expect(failures).toEqual([])
  } finally { await running.app.close() }
})
test('T03 快速缩放切换与扫描页提示', async () => {
  const { app, page } = await launchApp(await createTestData())
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))
  try {
    await importFixture(app, page, 'same-name-a/paper.pdf')
    await waitForPage(page, 1)
    await importFixture(app, page, 'same-name-b/paper.pdf')
    await waitForPage(page, 1)
    for (let index = 0; index < 8; index++) {
      await page.getByRole('button', { name: index % 2 ? '缩小' : '放大', exact: true }).click()
      await page.locator('.library-tree-doc-btn').nth(index % 2).click()
    }
    await waitForPage(page, 1)
    await importFixture(app, page, 'scanned.pdf')
    await waitForPage(page, 1)
    await expect(page.getByRole('status').filter({ hasText: '暂不支持 OCR' })).toBeVisible()
    expect(failures).toEqual([])
  } finally { await app.close() }
})

test('跨文献检索合成批注，筛选、高亮并跳到目标文献第 3 页', async () => {
  const { app, page } = await launchApp(await createTestData())
  try {
    await importFixture(app, page, 'valid.pdf')
    await waitForPage(page, 1)
    await page.evaluate(async () => {
      const [doc] = await window.paperflow.listDocuments()
      await window.paperflow.createAnnotation({
        documentId: doc.id, pageNumber: 3, color: 'yellow', quoteText: 'Synthetic quote',
        note: '合成测试笔记', rects: [], sentenceIds: []
      })
    })
    await importFixture(app, page, 'same-name-b/paper.pdf')
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant B')
    await waitForPage(page, 1)
    await page.getByRole('searchbox', { name: '搜索文献' }).fill('笔')
    const region = page.getByRole('region', { name: '批注与译文匹配结果' })
    await region.getByRole('button', { name: '译文', exact: true }).click()
    await expect(region.getByRole('status')).toContainText('显示 0 条')
    await region.getByRole('button', { name: '批注', exact: true }).click()
    await expect(region.locator('mark')).toHaveText('笔')
    await region.locator('.library-cross-hit-btn').click()
    await expect(page.getByRole('spinbutton', { name: '当前页码' })).toHaveValue('3')
    await waitForPage(page, 3)
    await expect(page.locator('.pdf-page[data-page-number="3"] .textLayer')).toContainText('Selectable text on page 3 - Variant A')
  } finally {
    await app.close()
  }
})

test('支持关闭当前所有 PDF 且在初次无文献/关闭全部后于阅读视口中心展示鼓励话语与图标', async () => {
  const data = await createTestData()
  let running = await launchApp(data)
  const failures: string[] = []
  running.page.on('pageerror', error => failures.push(error.message))

  const expectEmptyStageCentered = async (page: Page): Promise<void> => {
    const panel = page.locator('.reader-panel--primary')
    const stage = page.getByTestId('empty-reader-stage')
    const icon = page.getByTestId('empty-reader-icon')
    await expect(stage).toBeVisible()
    await expect(icon).toBeVisible()
    await expect(page.locator('.translation-panel')).toHaveCount(0)
    await expect(page.getByTestId('pdf-tab-strip')).toHaveCount(0)
    await expect(page.locator('.pdf-page')).toHaveCount(0)
    const [panelBox, stageBox] = await Promise.all([panel.boundingBox(), stage.boundingBox()])
    expect(panelBox).not.toBeNull()
    expect(stageBox).not.toBeNull()
    const panelMidX = panelBox!.x + panelBox!.width / 2
    const panelMidY = panelBox!.y + panelBox!.height / 2
    const stageMidX = stageBox!.x + stageBox!.width / 2
    const stageMidY = stageBox!.y + stageBox!.height / 2
    expect(Math.abs(stageMidX - panelMidX)).toBeLessThanOrEqual(6)
    expect(Math.abs(stageMidY - panelMidY)).toBeLessThanOrEqual(6)
  }

  try {
    let { app, page } = running

    // 1. 初次启动无 PDF：完整阅读视口正中央展示图标与鼓励语
    await expectEmptyStageCentered(page)
    await expect(page.getByTestId('empty-reader-stage')).toContainText('Foliopair 双栏对照阅读工作台')
    await expect(page.getByRole('button', { name: '选择 PDF 文件', exact: true })).toBeVisible()

    // 2. 导入第 1 篇 PDF 后，单标签页依然提供 × 关闭按钮；关闭后进入带鼓励语的空白工作台
    await importFixture(app, page, 'valid.pdf')
    await waitForPage(page, 1)
    await expect(page.getByTestId('pdf-tab-strip')).toBeVisible()
    const singleTabClose = page.locator('[data-testid^="pdf-tab-close-"]').first()
    await expect(singleTabClose).toBeVisible()
    await singleTabClose.click()

    await expectEmptyStageCentered(page)
    await expect(page.getByTestId('empty-reader-stage')).toContainText('工作台已清空 · 文献库中共有 1 篇文献')
    await expect(page.getByTestId('empty-stage-resume-btn')).toBeVisible()

    const initialHeadline = await page.locator('[data-testid="empty-reader-stage"] h1').innerText()
    await page.getByTestId('empty-stage-next-quote-btn').click()
    await expect(page.locator('[data-testid="empty-reader-stage"] h1')).not.toHaveText(initialHeadline)

    // 3. 重启应用后保持“全部关闭”空白状态，点击「继续阅读最近文献」可直接恢复打开
    await app.close()
    running = await launchApp(data)
    ;({ app, page } = running)
    page.on('pageerror', error => failures.push(error.message))

    await expect(page.locator('.library-tree-doc-btn')).toHaveCount(1, { timeout: 10000 })
    await expectEmptyStageCentered(page)
    await expect(page.getByTestId('empty-reader-stage')).toContainText('工作台已清空 · 文献库中共有 1 篇文献')
    await expect(page.getByRole('navigation', { name: '最近阅读' })).toContainText('第 1 页')
    await page.getByTestId('empty-stage-resume-btn').click()
    await waitForPage(page, 1)

    // 4. 再导入第 2 篇形成多标签，点击「关闭全部」一键清空并保留文献库，收起侧栏可居中触发「展开文献库」
    await importFixture(app, page, 'same-name-b/paper.pdf')
    await waitForPage(page, 1)
    const closeAllBtn = page.getByTestId('pdf-tabs-close-all-btn')
    await expect(closeAllBtn).toBeVisible()
    await closeAllBtn.click()

    await expectEmptyStageCentered(page)
    await expect(page.getByTestId('empty-reader-stage')).toContainText('工作台已清空 · 文献库中共有 2 篇文献')
    await expect(page.getByRole('navigation', { name: '最近阅读' }).getByRole('button')).toHaveCount(2)
    await expect(page.locator('.library-tree-doc-btn')).toHaveCount(2)

    await page.getByRole('button', { name: '切换文献库侧边栏', exact: true }).click()
    await expect(page.getByTestId('empty-stage-expand-library-btn')).toBeVisible()
    await expectEmptyStageCentered(page)
    await page.getByTestId('empty-stage-expand-library-btn').click()
    await expect(page.getByTestId('empty-stage-expand-library-btn')).toHaveCount(0)

    expect(failures).toEqual([])
  } finally {
    await running.app.close().catch(() => {})
  }
})
