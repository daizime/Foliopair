import { expect, test, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { createTestData, importFixture, launchApp } from './helpers'

async function openCenter(page: Page) {
  await page.getByRole('button', { name: '翻译任务中心', exact: true }).click()
  const panel = page.getByRole('dialog', { name: '翻译任务中心', exact: true })
  await expect(panel).toBeVisible()
  return panel
}

test('任务中心按篇排队，暂停及中途重启后显式续译，已完成页不重发', async () => {
  const profile = await createTestData()
  const errors: string[] = []
  const pages: number[] = []
  let holdSecondPage = true
  let disconnected = 0
  // 两份三页合成素材。仅用回环服务替代翻译模型，按待译块的页码拦住第二页，
  // 避免依赖翻译速度、固定延时或上页参考上下文中也出现的原文。
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: { content: string }[] }
      const payload = body.messages.at(-1)!.content.trim().split('\n').at(-1)!
      const blocks = JSON.parse(payload) as { id: string; text: string }[]
      const match = /^p(\d+)-/.exec(blocks[0].id)
      if (match) {
        const number = Number(match[1])
        pages.push(number)
        if (number === 2 && holdSecondPage) {
          res.once('close', () => { disconnected++ })
          return // 由暂停或退出触发实际网络取消
        }
      }
      const translations = blocks.map(({ id, text }) => ({ id, text: '合成译文 ' + text }))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations }) } }] }))
    } catch (error) {
      errors.push(String(error))
      res.writeHead(500).end()
    }
  })
  let running = await launchApp(profile, { deviceScaleFactor: 1 })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const { page, app } = running
    page.on('pageerror', error => errors.push(error.message))
    await importFixture(app, page, 'valid.pdf')
    await importFixture(app, page, 'same-name-b/paper.pdf')
    const docs = await page.evaluate(() => window.paperflow.listDocuments())
    expect(docs).toHaveLength(2)
    await page.getByRole('button', { name: '翻译设置', exact: true }).click()
    await page.getByLabel('API Base URL', { exact: true }).fill(`http://127.0.0.1:${port}/v1`)
    await page.getByLabel('API 模型名称', { exact: true }).fill('synthetic-queue')
    await page.getByLabel('API Key', { exact: true }).fill('synthetic-local-only')
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await expect(page.getByTestId('header-engine-btn')).toContainText('synthetic-queue')

    const panel = await openCenter(page)
    await panel.getByLabel('并发文献数', { exact: true }).selectOption('1')
    for (const doc of docs) await panel.getByLabel('选择 ' + doc.displayTitle, { exact: true }).check()
    expect(pages).toEqual([])
    await panel.getByRole('button', { name: '开始翻译', exact: true }).click()
    await expect.poll(() => pages.includes(2), { timeout: 15000 }).toBe(true)
    const first = await panel.locator('[data-status="running"]').getAttribute('data-testid')
    const second = await panel.locator('[data-status="waiting"]').getAttribute('data-testid')
    const ids = docs.map(doc => 'translation-task-' + doc.id)
    expect([first, second].sort()).toEqual(ids.sort())
    const active = panel.getByTestId(first!)
    const waiting = panel.getByTestId(second!)
    await expect(active).toContainText('已处理 1/3 页')
    await expect(waiting).toContainText('已处理 0/3 页')
    const firstPageRequests = pages.filter(p => p === 1).length
    expect(firstPageRequests).toBeGreaterThan(0)
    await waiting.getByRole('button', { name: '暂停', exact: true }).click()
    await active.getByRole('button', { name: '暂停', exact: true }).click()
    await expect(active).toHaveAttribute('data-status', 'paused')
    await expect(waiting).toHaveAttribute('data-status', 'paused')
    await expect.poll(() => disconnected).toBe(1)
    // 单篇恢复后在第二页仍未完成时退出，分别验证运行中与主动暂停的两种重启状态。
    const previousRequests = pages.length
    await active.getByRole('button', { name: '继续', exact: true }).click()
    await expect.poll(() => pages.slice(previousRequests), { timeout: 15000 }).toEqual([2])
    await app.close()
    await expect.poll(() => disconnected).toBe(2)
    const beforeRestart = pages.length
    holdSecondPage = false
    running = await launchApp(profile, { deviceScaleFactor: 1 })
    running.page.on('pageerror', error => errors.push(error.message))
    const reopened = await openCenter(running.page)
    const resumed = reopened.getByTestId(first!)
    const pending = reopened.getByTestId(second!)
    await expect(resumed).toHaveAttribute('data-status', 'paused')
    await expect(pending).toHaveAttribute('data-status', 'paused')
    await expect(resumed).toContainText('已处理 1/3 页')
    expect(pages).toHaveLength(beforeRestart)
    await resumed.getByRole('button', { name: '继续', exact: true }).click()
    await expect(resumed).toHaveAttribute('data-status', 'completed', { timeout: 20000 })
    await expect(resumed).toContainText('已处理 3/3 页')
    await expect(pending).toHaveAttribute('data-status', 'paused')
    expect(pages.filter(p => p === 1)).toHaveLength(firstPageRequests)
    expect(pages.slice(beforeRestart)).toEqual(expect.arrayContaining([2, 3]))
    await pending.getByRole('button', { name: '继续', exact: true }).click()
    await expect(pending).toHaveAttribute('data-status', 'completed', { timeout: 20000 })
    await reopened.getByRole('button', { name: '清除已完成', exact: true }).click()
    await expect(reopened.locator('[data-status]')).toHaveCount(0)
    for (const { id } of docs) {
      const saved = await running.page.evaluate(docId => window.paperflow.listDocumentTranslations(docId), id)
      expect(saved.map(entry => entry.pageNumber).sort()).toEqual([1, 2, 3])
      for (const entry of saved) expect(entry.items[0].translatedText).toContain('合成译文')
    }
    expect(errors).toEqual([])
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
    await running.app.close()
  }
})
