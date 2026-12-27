import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { createTestData, launchApp } from './helpers'

async function importLocalFile(app: ElectronApplication, page: Page, filePath: string): Promise<void> {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, filePath)
  await page.getByRole('button', { name: '导入 PDF', exact: true }).click()
  await expect(page.getByRole('button', { name: '导入 PDF', exact: true })).toBeEnabled({ timeout: 30000 })
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(payload))
}

async function waitForPageReady(page: Page, pageNumber: number): Promise<void> {
  await expect(page.locator(`.pdf-page[data-page-number="${pageNumber}"]`)).toHaveAttribute('data-rendered', 'true', {
    timeout: 30000
  })
  await expect(page.locator(`.translation-page[data-page-number="${pageNumber}"]`)).toHaveAttribute(
    'data-analyzed',
    'true',
    { timeout: 30000 }
  )
}

// 合成长段落学术论文 PDF（仅用于端到端回归测试，覆盖长引文底部栏防溢出与译文双向批注）
async function createSyntheticLongParagraphPdf(filePath: string): Promise<void> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const page = doc.addPage([612, 792])

  page.drawText('Synthetic Memory Disaggregation Benchmark Study', {
    x: 56,
    y: 726,
    size: 16,
    font: bold
  })

  const longParagraphLines = [
    'First, the rigid boundary of per-machine resources makes accurate prediction',
    'insufficient when bursty OLAP workloads suddenly expand across compute nodes.',
    'When a memory spike occurs, local CPU and memory cannot elastically scale,',
    'causing transient contention or slow autoscaling and out-of-memory failures.',
    'Production evidence confirms that even small forecasting errors amplify under',
    'high utilization, and a complete approximation of future demand is impossible.',
    'Second, most prior work assumes tightly coupled CPU and memory allocations,',
    'which leads to chronic resource mismatch across heterogeneous query stages.'
  ]

  let y = 678
  for (const line of longParagraphLines) {
    page.drawText(line, { x: 56, y, size: 11.5, font })
    y -= 17
  }

  const secondParagraphLines = [
    'Disaggregated memory pools decouple local compute capacity from remote DRAM.',
    'Fine-grained cache eviction keeps latency predictable during concurrent scans.'
  ]
  y -= 26
  for (const line of secondParagraphLines) {
    page.drawText(line, { x: 56, y, size: 11.5, font })
    y -= 17
  }

  const bytes = await doc.save({ useObjectStreams: false })
  await writeFile(filePath, bytes)
}

test('长引文批注条不超出窗口，且原文/译文双向高亮与点击双向看笔记在双栏与纯译文下生效', async () => {
  const server = createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (req.method === 'POST' && url.endsWith('/chat/completions')) {
      const body = JSON.parse(await readRequestBody(req)) as {
        messages?: Array<{ role: string; content: string }>
      }
      const userMsg = body.messages?.[body.messages.length - 1]?.content ?? ''
      if (/Reply strictly with:\s*OK/i.test(userMsg)) {
        writeJson(res, 200, { choices: [{ message: { content: 'OK' } }] })
        return
      }
      const rawJson = userMsg.slice(userMsg.lastIndexOf('\n') + 1)
      const items = JSON.parse(rawJson) as Array<{ id: string; text: string }>
      const translations = items.map(item => {
        if (item.text.includes('Synthetic Memory Disaggregation')) {
          return { id: item.id, text: '合成内存解耦基准研究' }
        }
        if (item.text.includes('rigid boundary')) {
          return {
            id: item.id,
            text: '首先，单机资源的刚性边界使得准确预测在突发负载下仍不足以应对。当内存峰值发生时，本地计算与内存无法弹性扩展，进而引发瞬时争用或内存耗尽故障。生产经验证实，即使很小的预测误差也会在高利用率下被放大，未来需求难以被完全准确预估。其次，大多数既有研究假设处理器与内存紧密耦合，导致异构查询阶段长期存在资源失配。'
          }
        }
        if (item.text.includes('Disaggregated memory pools')) {
          return {
            id: item.id,
            text: '解耦内存池将本地计算容量与远端内存分离。细粒度缓存淘汰策略在并发扫描期间保持延迟可预测。'
          }
        }
        return { id: item.id, text: `合成译文：${item.text}` }
      })
      writeJson(res, 200, { choices: [{ message: { content: JSON.stringify({ translations }) } }] })
      return
    }
    writeJson(res, 404, { error: 'not found' })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Mock server failed to bind')
  const apiBaseUrl = `http://127.0.0.1:${addr.port}/v1`

  const tempDir = await mkdtemp(join(tmpdir(), 'paperflow-bilingual-ann-'))
  const pdfPath = join(tempDir, 'synthetic-long-paragraph.pdf')
  await createSyntheticLongParagraphPdf(pdfPath)

  const dataDir = await createTestData()
  let running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  running.page.on('pageerror', err => failures.push(err.message))

  try {
    const { app, page } = running
    await importLocalFile(app, page, pdfPath)
    await page.getByRole('group', { name: '视图模式', exact: true }).getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 1)

    // 配置本地合成翻译服务并翻译第 1 页
    await page.getByRole('button', { name: '翻译设置', exact: true }).click()
    await page.getByLabel('API Base URL', { exact: true }).fill(apiBaseUrl)
    await page.getByLabel('API 模型名称', { exact: true }).fill('mock-bilingual-v1')
    await page.getByLabel('API Key', { exact: true }).fill('sk-bilingual-e2e-12345')
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await page.getByRole('button', { name: '翻译本页', exact: true }).click()
    await expect(
      page.locator('.translation-page[data-page-number="1"] .translation-overlay-sentence').filter({ hasText: '刚性边界' }).first()
    ).toBeVisible({ timeout: 15000 })

    // 1. 框选左侧超长多句段落（~600 字符），创建黄色高亮，断言底部批注条严格落在窗口与阅读区内部，永不溢出
    const painted = page.locator('.pdf-page[data-page-number="1"] .pdf-page-surface:not(.pdf-page-surface--stale):not(.pdf-page-surface--staging) .textLayer span')
    const firstLineSpan = painted
      .filter({ hasText: 'First, the rigid boundary' })
      .first()
    const lastLineSpan = painted
      .filter({ hasText: 'heterogeneous query stages.' })
      .first()
    await firstLineSpan.scrollIntoViewIfNeeded()
    // 用真实首尾字符的矩形定位鼠标，避免读到缩放过渡中的旧文字层或空白边缘。
    const glyph = (span: Element, last: boolean) => {
      const node = span.firstChild
      if (!(node instanceof Text) || !node.length) throw new Error('合成 PDF 缺少文字节点')
      const range = document.createRange()
      const offset = last ? node.length - 1 : 0
      range.setStart(node, offset)
      range.setEnd(node, offset + 1)
      const r = range.getBoundingClientRect()
      return { x: r.x + r.width * (last ? 0.78 : 0.22), y: r.y + r.height / 2 }
    }
    const first = await firstLineSpan.evaluate(glyph, false)
    const last = await lastLineSpan.evaluate(glyph, true)
    await page.mouse.move(first.x, first.y)
    await page.mouse.down()
    await page.mouse.move(last.x, last.y, { steps: 12 })
    await page.mouse.up()
    const quote = await page.evaluate(() => window.getSelection()?.toString().replace(/\s+/g, ' ').trim())
    expect(quote).toMatch(/^First, the rigid boundary.*heterogeneous query stages\.$/)

    await expect(page.locator('.study-companion-bar')).toBeVisible({ timeout: 10000 })
    await page.getByRole('button', { name: '黄色高亮', exact: true }).click()
    const noteEditor = page.getByTestId('annotation-note-editor')
    await expect(noteEditor).toBeVisible()

    const assertComposerWithinWindow = async (expectCollapsedSidebar: boolean): Promise<void> => {
      const metrics = await page.evaluate(() => {
        const bar = document.querySelector<HTMLElement>('.study-companion-bar')
        const saveBtn = document.querySelector<HTMLElement>('.study-note-composer__actions .study-companion-btn--primary')
        const closeBtn = document.querySelector<HTMLElement>('.study-companion-close')
        const sidebar = document.querySelector<HTMLElement>('.library-panel')
        const barRect = bar?.getBoundingClientRect()
        const saveRect = saveBtn?.getBoundingClientRect()
        const closeRect = closeBtn?.getBoundingClientRect()
        const sidebarRect = sidebar?.getBoundingClientRect()
        return {
          winWidth: window.innerWidth,
          barRect: barRect ? { left: barRect.left, right: barRect.right, width: barRect.width } : null,
          saveRect: saveRect ? { left: saveRect.left, right: saveRect.right } : null,
          closeRect: closeRect ? { left: closeRect.left, right: closeRect.right } : null,
          sidebarRight: sidebarRect ? sidebarRect.right : 0
        }
      })
      expect(metrics.barRect).not.toBeNull()
      expect(metrics.saveRect).not.toBeNull()
      expect(metrics.closeRect).not.toBeNull()
      expect(metrics.barRect!.left).toBeGreaterThanOrEqual(expectCollapsedSidebar ? 8 : metrics.sidebarRight - 1)
      expect(metrics.barRect!.right).toBeLessThanOrEqual(metrics.winWidth - 8)
      expect(metrics.barRect!.width).toBeLessThanOrEqual(570)
      expect(metrics.saveRect!.right).toBeLessThanOrEqual(metrics.winWidth - 8)
      expect(metrics.closeRect!.right).toBeLessThanOrEqual(metrics.winWidth - 8)
    }

    await assertComposerWithinWindow(false)
    await page.getByLabel('批注笔记输入框', { exact: true }).fill('超长段落批注：验证底部栏防溢出与双栏同步黄色高亮')

    // 收起文献库再检查一次居中与防溢出
    await page.getByRole('button', { name: '切换文献库侧边栏', exact: true }).click()
    await assertComposerWithinWindow(true)

    // 可选截图留证（由环境变量触发，不影响常规测试速度）
    const screenshotDir = process.env.PAPERFLOW_BILINGUAL_SCREENSHOT_DIR
    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, 'bilingual-note-light.png') })
      const themeBtn = page.getByRole('button', { name: '切换阅读主题', exact: true })
      const themeMenu = page.getByTestId('theme-menu-popover')
      await themeBtn.click()
      await themeMenu.getByRole('button', { name: /护眼/ }).click()
      await page.waitForTimeout(120)
      await page.screenshot({ path: join(screenshotDir, 'bilingual-note-sepia.png') })
      await themeBtn.click()
      await themeMenu.getByRole('button', { name: /深色/ }).click()
      await page.waitForTimeout(120)
      await page.screenshot({ path: join(screenshotDir, 'bilingual-note-dark.png') })
      await themeBtn.click()
      await themeMenu.getByRole('button', { name: /明亮/ }).click()
      await page.waitForTimeout(80)
    }

    await page.getByRole('button', { name: '保存批注', exact: true }).click()
    await expect(noteEditor).toHaveCount(0)
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    // 验证左右两栏同时显示黄色持久高亮，且点击右侧译文高亮可直接查看/编辑这条在原文创建的笔记
    await expect(page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--yellow').first()).toBeVisible()
    await expect(
      page.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--yellow').first()
    ).toBeVisible()

    const firstAnnotatedTranslatedSentence = page
      .locator('.translation-page[data-page-number="1"] .translation-overlay-sentence.has-annotation')
      .filter({ hasText: '刚性边界' })
      .first()
    await firstAnnotatedTranslatedSentence.click()
    await expect(noteEditor).toBeVisible()
    await expect(page.getByLabel('批注笔记输入框', { exact: true })).toHaveValue(
      '超长段落批注：验证底部栏防溢出与双栏同步黄色高亮'
    )
    await expect(
      page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--yellow.is-editing').first()
    ).toBeVisible()
    await expect(
      page.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--yellow.is-editing').first()
    ).toBeVisible()
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    // 2. 在译文区直接选中句子做粉色高亮笔记：验证原文与译文同时粉色高亮，且点原文或译文都能打开这条笔记
    const rightSecondParaSentence1 = page
      .locator('.translation-page[data-page-number="1"] .translation-overlay-sentence')
      .filter({ hasText: '解耦内存池将本地计算容量与远端内存分离' })
      .first()
    await rightSecondParaSentence1.scrollIntoViewIfNeeded()
    await rightSecondParaSentence1.click()
    await expect(page.locator('.study-companion-bar')).toBeVisible()
    await page.getByRole('button', { name: '粉色高亮', exact: true }).click()
    await expect(noteEditor).toBeVisible()
    await expect(noteEditor.locator('.study-note-composer__quote')).toContainText('解耦内存池')
    await page.getByLabel('批注笔记输入框', { exact: true }).fill('在译文区直接写下的粉色双向笔记')
    await page.getByRole('button', { name: '保存批注', exact: true }).click()
    await expect(noteEditor).toHaveCount(0)
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    const leftPinkHighlight = page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--pink').first()
    const rightPinkHighlight = page
      .locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--pink')
      .first()
    await expect(leftPinkHighlight).toBeVisible()
    await expect(rightPinkHighlight).toBeVisible()

    // 点击左侧原文粉色高亮 -> 应弹出在译文区写下的具体笔记
    const leftPinkBox = (await leftPinkHighlight.boundingBox())!
    await page.mouse.click(leftPinkBox.x + leftPinkBox.width / 2, leftPinkBox.y + leftPinkBox.height / 2)
    await expect(noteEditor).toBeVisible()
    await expect(page.getByLabel('批注笔记输入框', { exact: true })).toHaveValue('在译文区直接写下的粉色双向笔记')
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    // 点击右侧译文粉色高亮 -> 同样弹出该笔记，并测试改色同步
    await rightSecondParaSentence1.click()
    await expect(noteEditor).toBeVisible()
    await expect(page.getByLabel('批注笔记输入框', { exact: true })).toHaveValue('在译文区直接写下的粉色双向笔记')
    await page.getByRole('button', { name: '绿色高亮', exact: true }).click()
    await expect(page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--green').first()).toBeVisible()
    await expect(
      page.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--green').first()
    ).toBeVisible()
    await expect(page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--pink')).toHaveCount(0)
    await expect(page.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--pink')).toHaveCount(0)
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    // 3. 切到「纯译文」模式，在译文第二句做蓝色高亮笔记，切回「双栏」验证原文侧也已同步高亮且可点开查看
    await page.getByRole('group', { name: '视图模式', exact: true }).getByRole('button', { name: '译文', exact: true }).click()
    const rightSecondParaSentence2 = page
      .locator('.translation-page[data-page-number="1"] .translation-overlay-sentence')
      .filter({ hasText: '细粒度缓存淘汰策略' })
      .first()
    await expect(rightSecondParaSentence2).toBeVisible()
    await rightSecondParaSentence2.click()
    await page.getByRole('button', { name: '蓝色高亮', exact: true }).click()
    await expect(noteEditor).toBeVisible()
    await page.getByLabel('批注笔记输入框', { exact: true }).fill('纯译文模式创建的蓝色笔记')
    await page.getByRole('button', { name: '保存批注', exact: true }).click()
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    await expect(
      page.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--blue').first()
    ).toBeVisible()
    await rightSecondParaSentence2.click()
    await expect(page.getByLabel('批注笔记输入框', { exact: true })).toHaveValue('纯译文模式创建的蓝色笔记')
    await page.getByRole('button', { name: '取消当前选中', exact: true }).click()

    await page.getByRole('group', { name: '视图模式', exact: true }).getByRole('button', { name: '双栏', exact: true }).click()
    const leftBlueHighlight = page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--blue').first()
    await expect(leftBlueHighlight).toBeVisible()
    const leftBlueBox = (await leftBlueHighlight.boundingBox())!
    await page.mouse.click(leftBlueBox.x + leftBlueBox.width / 2, leftBlueBox.y + leftBlueBox.height / 2)
    await expect(page.getByLabel('批注笔记输入框', { exact: true })).toHaveValue('纯译文模式创建的蓝色笔记')

    // 4. 删除蓝色批注 -> 原文和译文侧同步消失
    await page.getByRole('button', { name: '删除批注', exact: true }).click()
    await expect(page.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--blue')).toHaveCount(0)
    await expect(page.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--blue')).toHaveCount(0)

    // 5. 重启应用确认原文与译文双向高亮均从 SQLite 完整恢复
    await running.app.close()
    running = await launchApp(dataDir, { deviceScaleFactor: 1 })
    const p2 = running.page
    p2.on('pageerror', err => failures.push(err.message))
    await waitForPageReady(p2, 1)
    await expect(p2.locator('.pdf-page[data-page-number="1"] .pdf-annotation-highlight--green').first()).toBeVisible({
      timeout: 15000
    })
    await expect(
      p2.locator('.translation-page[data-page-number="1"] .translation-annotation-polygon--green').first()
    ).toBeVisible({ timeout: 15000 })
    await p2
      .locator('.translation-page[data-page-number="1"] .translation-overlay-sentence.has-annotation')
      .filter({ hasText: '解耦内存池' })
      .first()
      .click()
    await expect(p2.getByLabel('批注笔记输入框', { exact: true })).toHaveValue('在译文区直接写下的粉色双向笔记')

    expect(failures).toEqual([])
  } finally {
    await running.app.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(tempDir, { recursive: true, force: true })
  }
})
