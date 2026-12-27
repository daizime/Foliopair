import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createTestData, importFixture, launchApp } from './helpers'

test('全库原文检索覆盖未阅读的合成 PDF，点击第三页命中并在重启后复用索引', async () => {
  const dataDir = await createTestData()
  let running = await launchApp(dataDir)
  const query = 'page 3 - Variant A'
  try {
    await importFixture(running.app, running.page, 'same-name-b/paper.pdf')
    await expect(running.page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant B')
    // 只入库，不通过阅读器打开 A 或扫描件，排除依赖已读页面的索引。
    for (const name of ['valid.pdf', 'scanned.pdf']) {
      const bytes = Array.from(await readFile(resolve('tests/fixtures', name)))
      await running.page.evaluate(
        ({ name, bytes }) => window.paperflow.importPdfBytes({ originalFilename: name, bytes: Uint8Array.from(bytes) }),
        { name, bytes }
      )
    }
    await running.app.close()
    running = await launchApp(dataDir)
    const page = running.page
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer')).toContainText('Variant B')
    await page.getByRole('searchbox', { name: '搜索文献' }).fill(query)
    const results = page.locator('.library-cross-hits')
    await results.getByRole('button', { name: '原文', exact: true }).click()
    const progress = results.getByTestId('original-index')
    await expect(progress).toContainText('索引完成 · 3/3 篇', { timeout: 30000 })
    await expect(progress).toContainText('1 页没有可检索的文字')
    const hit = results.locator('.library-cross-hit-btn')
    await expect(hit).toHaveCount(1)
    await expect(hit.locator('mark')).toHaveText(query)
    await expect(hit).toContainText('P.3')
    await hit.click()
    await expect(page.getByRole('spinbutton', { name: '当前页码' })).toHaveValue('3')
    const target = page.locator('.pdf-page[data-page-number="3"]')
    await expect(target.locator('.textLayer')).toContainText(query)
    await expect(target.locator('.pdf-search-match--active').first()).toBeVisible({ timeout: 15000 })

    await running.app.close()
    running = await launchApp(dataDir)
    // 不主动进入原文筛选，不触发新一轮索引，直接从“全部”中查出已有记录。
    await running.page.getByRole('searchbox', { name: '搜索文献' }).fill(query)
    await expect(running.page.locator('.library-cross-hit-btn').filter({ hasText: '原文' })).toContainText('P.3')
  } finally {
    await running.app.close()
  }
})
