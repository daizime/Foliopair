import { expect, test } from '@playwright/test'
import { createTestData, importFixture, launchApp } from './helpers'

test('600 页合成 PDF 共享原文观察器，退出双栏释放译文底图', async () => {
  const { app, page } = await launchApp(await createTestData(), { deviceScaleFactor: 1 })
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))
  try {
    // 透传真实浏览器 API，记录观察器及实际分配的位图，不替换 PDF 渲染。
    const probe = await page.evaluateHandle(() => {
      const bitmaps: ImageBitmap[] = []
      let beforeSplit: ImageBitmap[] = []
      const observers = new Set<IntersectionObserver>()
      const observe = IntersectionObserver.prototype.observe
      IntersectionObserver.prototype.observe = function (element: Element) {
        if (element.classList.contains('pdf-page')) observers.add(this)
        return observe.call(this, element)
      }
      const create = window.createImageBitmap
      window.createImageBitmap = new Proxy(create, {
        apply(target, self, args: unknown[]) {
          const task: Promise<ImageBitmap> = Reflect.apply(target, self, args)
          if (args[0] instanceof HTMLCanvasElement) {
            void task.then(bitmap => bitmaps.push(bitmap)).catch(() => {})
          }
          return task
        }
      })
      return {
        markBeforeSplit() { beforeSplit = bitmaps.filter(bitmap => bitmap.width > 0) },
        splitReleased: () => beforeSplit.length > 0 && beforeSplit.every(bitmap => bitmap.width === 0),
        counts: () => ({
          observers: observers.size, created: bitmaps.length,
          live: bitmaps.filter(bitmap => bitmap.width > 0).length
        })
      }
    })
    await importFixture(app, page, 'verification/reader/long-600.pdf')
    await expect(page.locator('.pdf-page')).toHaveCount(600)
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true')
    const counts = () => probe.evaluate(p => p.counts())
    expect(await counts()).toEqual({ observers: 1, created: 0, live: 0 })
    const modes = page.getByRole('group', { name: '视图模式', exact: true })
    await modes.getByRole('button', { name: '双栏', exact: true }).click()
    const mirror = page.locator('.translation-page[data-page-number="1"] canvas.translation-page-bg')
    await expect(mirror).toBeVisible({ timeout: 30000 })
    expect((await counts()).live).toBeGreaterThan(0)
    const canvas = await mirror.elementHandle()
    if (!canvas) throw new Error('译文底图未挂载')
    await modes.getByRole('button', { name: '原文', exact: true }).click()
    await expect.poll(async () => (await counts()).live).toBe(0)
    await expect.poll(() => canvas.evaluate(el => (el as HTMLCanvasElement).width)).toBe(0)
    const previous = await counts()
    await modes.getByRole('button', { name: '双栏', exact: true }).click()
    await expect(mirror).toBeVisible({ timeout: 30000 })
    expect((await counts()).created).toBeGreaterThan(previous.created)
    expect((await counts()).live).toBeGreaterThan(0)
    expect(await mirror.evaluate(el => (el as HTMLCanvasElement).width)).toBeGreaterThan(0)
    await probe.evaluate(p => p.markBeforeSplit())
    await page.getByTestId('compare-mode-toggle').click()
    await expect(page.getByTestId('split-pane-secondary')).toBeVisible()
    await expect.poll(() => probe.evaluate(p => p.splitReleased())).toBe(true)
    expect(failures).toEqual([])
    await probe.dispose()
  } finally {
    await app.close()
  }
})
