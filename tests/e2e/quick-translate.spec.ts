import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { expect, test, type Page } from '@playwright/test'
import { createTestData, launchApp } from './helpers'
import { traceSelection } from './selection-probe'

/** 生成含短句段与长段落的合成英文学术 PDF 测试素材（用于端到端划词即时翻译验证）。 */
async function createSyntheticQuickTranslatePdf(dir: string): Promise<string> {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([612, 792])
  const font = await pdf.embedFont(StandardFonts.Helvetica)

  const lines: Array<{ text: string; y: number; size?: number }> = [
    { text: 'Synthetic Quick Translate Study', y: 720, size: 15 },
    { text: 'The throughput degrades under contention.', y: 660 },
    { text: 'Modern readers preserve exact coordinates.', y: 642 },
    {
      text: 'First sentence introduces disaggregated memory pooling for modern analytical engines.',
      y: 575
    },
    {
      text: 'Second sentence examines scheduling overhead across multiple remote compute nodes.',
      y: 557
    },
    {
      text: 'Third sentence shows how caching hierarchies reduce tail latency under heavy contention.',
      y: 539
    },
    {
      text: 'Fourth sentence summarizes comprehensive empirical benchmarks across diverse workloads.',
      y: 521
    }
  ]

  for (const line of lines) {
    page.drawText(line.text, { x: 56, y: line.y, size: line.size ?? 11.5, font })
  }

  const outPath = join(dir, 'synthetic-quick-translate.pdf')
  await writeFile(outPath, await pdf.save())
  return outPath
}

interface SubstringBox {
  startX: number
  startY: number
  endX: number
  endY: number
}

/** 通过真实文字层 Range 计算目标子串的起止像素坐标，再由真实鼠标拖拽划选。 */
async function dragSelectTextInPage1(page: Page, startNeedle: string, endNeedle = startNeedle, interrupt = false): Promise<void> {
  const box = await page.evaluate(
    ({ startNeedle: sNeedle, endNeedle: eNeedle }): SubstringBox | null => {
      const layer = document.querySelector<HTMLElement>('.pdf-page[data-page-number="1"] .textLayer')
      if (!layer) return null
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      let current: Node | null
      while ((current = walker.nextNode())) {
        if (current instanceof Text && current.data.length > 0) nodes.push(current)
      }

      const locate = (needle: string): { node: Text; start: number; end: number } | null => {
        for (const node of nodes) {
          const idx = node.data.indexOf(needle)
          if (idx !== -1) return { node, start: idx, end: idx + needle.length }
        }
        return null
      }

      const a = locate(sNeedle)
      const b = locate(eNeedle)
      if (!a || !b) return null

      const startRange = document.createRange()
      startRange.setStart(a.node, a.start)
      startRange.setEnd(a.node, Math.min(a.node.length, a.start + 1))
      const startRect = startRange.getBoundingClientRect()

      const endRange = document.createRange()
      endRange.setStart(b.node, Math.max(0, b.end - 1))
      endRange.setEnd(b.node, b.end)
      const endRect = endRange.getBoundingClientRect()

      if (startRect.width <= 0 || endRect.width <= 0) return null
      return {
        startX: startRect.left + 1,
        startY: startRect.top + startRect.height / 2,
        endX: endRect.right - 1,
        endY: endRect.top + endRect.height / 2
      }
    },
    { startNeedle, endNeedle }
  )

  if (!box) {
    throw new Error(`无法在文字层定位待划选文本：${startNeedle} .. ${endNeedle}`)
  }

  await page.mouse.move(box.startX, box.startY)
  await page.mouse.down()
  if (interrupt) {
    await page.mouse.move(box.startX + (box.endX - box.startX) * 0.4, box.endY, { steps: 4 })
    const partial = await page.evaluate(() => window.getSelection()?.toString())
    expect(partial).toContain('throughput')
    // 只模拟取消事件，实际临时选区仍由鼠标在 PDF.js 文字层上拖出。
    await page.locator('.pdf-scroll').dispatchEvent('pointercancel', { pointerType: 'mouse' })
    // 取消事件由脚本注入，移出原点击目标再释放 Playwright 的真实鼠标按键。
    await page.mouse.move(10, 90)
    await page.mouse.up()
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
    return
  }
  await page.mouse.move(box.endX, box.endY, { steps: 10 })
  await page.mouse.up()
}

test('划选免 Token 即时翻译：离线词典、本页译作反查、整句复用、大段迷你译浮标及设置开关', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'foliopair-e2e-qt-'))
  const pdfPath = await createSyntheticQuickTranslatePdf(workDir)
  const dataDir = await createTestData()

  const bingPostQueries: string[] = []
  let openAiCalls = 0
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')

      if (url.pathname === '/quick-translate/bing/translator') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'MUID=e2e-cookie; Path=/'
        })
        res.end(
          '<html><script>IG:"E2E_IG";var params_AbusePreventionHelper = [1700000000,"E2E_TOK",3600000];</script><div data-iid="translator.5028"></div></html>'
        )
        return
      }

      if (url.pathname === '/quick-translate/bing/ttranslatev3') {
        const params = new URLSearchParams(body)
        const text = params.get('text') ?? ''
        bingPostQueries.push(text)
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify([
            {
              detectedLanguage: { language: 'en' },
              translations: [{ text: `必应译文：${text}`, to: 'zh-Hans' }]
            }
          ])
        )
        return
      }

      if (url.pathname === '/v1/chat/completions') {
        openAiCalls += 1
        const parsedBody = JSON.parse(body) as { messages: Array<{ role: string; content: string }> }
        const userPrompt = parsedBody.messages[parsedBody.messages.length - 1]?.content ?? ''
        const arrStart = userPrompt.lastIndexOf('[')
        const blocks = JSON.parse(userPrompt.slice(arrStart)) as Array<{ id: string; text: string }>
        const translations = blocks.map(item => {
          if (item.text.includes('The throughput degrades under contention')) {
            return {
              id: item.id,
              text: '在争用下吞吐量会下降。现代阅读器保留精确坐标。'
            }
          }
          if (item.text.includes('Synthetic Quick Translate Study')) {
            return { id: item.id, text: '合成划词翻译研究' }
          }
          return {
            id: item.id,
            text: '第一句介绍解聚内存池架构。第二句分析远程节点调度开销。第三句展示缓存层次如何降低争用尾延迟。第四句总结实证基准测试。'
          }
        })
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ translations }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
          })
        )
        return
      }

      res.writeHead(404)
      res.end('not found')
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  const prevTestBase = process.env.PAPERFLOW_TEST_LITERATURE_BASE
  process.env.PAPERFLOW_TEST_LITERATURE_BASE = baseUrl

  let app: Awaited<ReturnType<typeof launchApp>>['app'] | null = null
  try {
    const launched = await launchApp(dataDir, { deviceScaleFactor: 1 })
    app = launched.app
    const { page } = launched

    // 导入合成测试 PDF
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, pdfPath)
    await page.getByRole('button', { name: '导入 PDF', exact: true }).click()
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    await expect(page.locator('.pdf-page[data-page-number="1"] .textLayer span').first()).toBeVisible({
      timeout: 15000
    })

    // 1. 单击句子居中不应弹出划词翻译卡片
    const firstSentenceSpan = page
      .locator('.pdf-page[data-page-number="1"] .textLayer span')
      .filter({ hasText: 'The throughput degrades under contention.' })
      .first()
    await firstSentenceSpan.click()
    await page.waitForTimeout(300)
    await expect(page.getByTestId('quick-translate-popover')).toHaveCount(0)
    await expect(page.getByTestId('quick-translate-trigger')).toHaveCount(0)
    // 取消单击选中
    await page.keyboard.press('Escape')

    // 2. 拖拽划选单个英文单词 "contention" -> 直接弹出内置离线词典卡片（0 外网请求）
    await dragSelectTextInPage1(page, 'contention')
    const popover = page.getByTestId('quick-translate-popover')
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('quick-translate-source-badge')).toHaveText('离线词典')
    await expect(page.getByTestId('quick-translate-definitions')).toContainText('争用')
    expect(bingPostQueries.length).toBe(0)
    await page.getByTestId('quick-translate-close').click()
    await expect(popover).toHaveCount(0)

    // 3. 未授权时仅提示离线未命中，手动启用后才允许请求本机合成服务。
    await dragSelectTextInPage1(page, 'The throughput', 'contention.')
    await expect(popover).toContainText('当前已关闭')
    expect(bingPostQueries).toHaveLength(0)
    await page.getByTestId('quick-translate-close').click()
    await page.getByRole('button', { name: '应用设置', exact: true }).click()
    const settingsDialog = page.getByRole('dialog', { name: '应用设置', exact: true })
    await settingsDialog.getByRole('button', { name: '划词翻译', exact: true }).click()
    const onlineToggle = settingsDialog.getByTestId('settings-quick-translate-online-toggle')
    await expect(onlineToggle).not.toBeChecked()
    // 受控复选框要等主进程保存设置后才会更新，不能在 click 返回时立即判断状态。
    await onlineToggle.click()
    await expect(onlineToggle).toBeChecked()
    expect((await page.evaluate(() => window.paperflow.getQuickTranslateSettings())).onlineEnabled).toBe(true)
    await settingsDialog.getByRole('button', { name: '关闭应用设置', exact: true }).click()
    await page.keyboard.press('Escape')
    const finishSentence = await traceSelection(page, 'quick-translate-selection')
    await dragSelectTextInPage1(page, 'The throughput', 'contention.')
    const selectedSentence = await page.evaluate(() => window.getSelection()?.toString())
    await finishSentence()
    expect(selectedSentence).toBe('The throughput degrades under contention.')
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('quick-translate-source-badge')).toHaveText('Bing 翻译')
    expect(bingPostQueries).toEqual(['The throughput degrades under contention.'])
    await expect(page.getByTestId('quick-translate-text')).toContainText('必应译文：The throughput degrades under contention.')
    expect(bingPostQueries.length).toBe(1)

    // 关闭后再划同一句 -> 命中本地缓存，不重复发起外部请求
    await page.getByTestId('quick-translate-close').click()
    await page.mouse.click(20, 20)
    await dragSelectTextInPage1(page, 'The throughput', 'contention.')
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('quick-translate-source-badge')).toHaveText('本地缓存')
    expect(bingPostQueries.length).toBe(1)
    await page.getByTestId('quick-translate-close').click()

    // 手势中断时不得把半句话作为已提交的选区发给翻译服务。
    await dragSelectTextInPage1(page, 'The throughput', 'contention.', true)
    // 覆盖 140ms 延迟提交窗口，不能靠 Escape 提前取消来满足断言。
    await page.waitForTimeout(350)
    await expect(popover).toHaveCount(0)
    expect(bingPostQueries).toHaveLength(1)
    await page.keyboard.press('Escape')

    // 4. 拖拽划选大段长文本（4 句 > 180 字符）-> 仅出迷你「译」浮标，且零外网请求
    await dragSelectTextInPage1(page, 'First sentence introduces', 'diverse workloads.')
    const trigger = page.getByTestId('quick-translate-trigger')
    await expect(trigger).toBeVisible({ timeout: 5000 })
    await expect(popover).toHaveCount(0)
    expect(bingPostQueries.length).toBe(1)
    if (process.env.FOLIOPAIR_QT_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.FOLIOPAIR_QT_SCREENSHOT_DIR, 'qt-mini-trigger-light.png') })
    }

    // 点击迷你「译」浮标后展开并请求翻译
    await trigger.click()
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('quick-translate-source-badge')).toHaveText('Bing 翻译')
    expect(bingPostQueries.length).toBe(2)
    if (process.env.FOLIOPAIR_QT_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.FOLIOPAIR_QT_SCREENSHOT_DIR, 'qt-sentence-card-light.png') })
    }
    await page.getByTestId('quick-translate-close').click()

    // 5. 模拟当前页已有译文缓存：验证划词高亮「本句译作：争用」+ 划整句直接复用「本页译文」
    await page.evaluate(async url => {
      await window.paperflow.saveTranslationSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        glossary: [],
        openai: { baseUrl: `${url}/v1`, model: 'synthetic-model', apiKey: 'synthetic-key' },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })
    }, baseUrl)
    await page.getByRole('group', { name: '视图模式', exact: true }).getByRole('button', { name: '双栏', exact: true }).click()
    await expect(page.locator('.translation-page[data-page-number="1"]')).toHaveAttribute('data-analyzed', 'true', {
      timeout: 15000
    })
    await page.getByRole('button', { name: '翻译本页', exact: true }).click()
    await expect(page.locator('.translation-page[data-page-number="1"]')).toContainText('在争用下吞吐量会下降', {
      timeout: 15000
    })
    expect(openAiCalls).toBeGreaterThan(0)

    const bingCountBeforeTranslatedPage = bingPostQueries.length
    // 5a. 在已译页面划选 "contention" -> 离线词典自动高亮「本句译作：争用」
    await dragSelectTextInPage1(page, 'contention')
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('quick-translate-source-badge')).toHaveText('离线词典')
    await expect(page.getByTestId('quick-translate-context-match')).toContainText('本句译作')
    await expect(page.getByTestId('quick-translate-context-match')).toContainText('争用')
    expect(bingPostQueries.length).toBe(bingCountBeforeTranslatedPage)
    if (process.env.FOLIOPAIR_QT_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.FOLIOPAIR_QT_SCREENSHOT_DIR, 'qt-word-context-light.png') })
      await page.evaluate(() => window.paperflow.setWindowTheme('dark'))
      await page.locator('html').evaluate(el => { el.dataset.theme = 'dark' })
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(process.env.FOLIOPAIR_QT_SCREENSHOT_DIR, 'qt-word-context-dark.png') })
      await page.evaluate(() => window.paperflow.setWindowTheme('light'))
      await page.locator('html').evaluate(el => { el.dataset.theme = 'light' })
      await page.waitForTimeout(100)
    }
    await page.getByTestId('quick-translate-close').click()

    // 5b. 在已译页面划选整句 "The throughput degrades under contention." -> 直接复用「本页译文」（0 外网）
    await dragSelectTextInPage1(page, 'The throughput', 'contention.')
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(page.getByTestId('quick-translate-source-badge')).toHaveText('本页译文')
    await expect(page.getByTestId('quick-translate-text')).toContainText('在争用下吞吐量会下降')
    expect(bingPostQueries.length).toBe(bingCountBeforeTranslatedPage)
    await page.getByTestId('quick-translate-close').click()

    // 6. 在「应用设置 -> 划词翻译」中关闭总开关 -> 划词不再自动弹出
    await page.getByRole('button', { name: '应用设置', exact: true }).click()
    await settingsDialog.getByRole('button', { name: '划词翻译', exact: true }).click()
    await expect(settingsDialog.getByTestId('settings-quick-translate-dict-stats')).toContainText('80,030')
    if (process.env.FOLIOPAIR_QT_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.FOLIOPAIR_QT_SCREENSHOT_DIR, 'qt-settings-light.png') })
    }
    const masterToggle = settingsDialog.getByTestId('settings-quick-translate-enabled-toggle')
    await expect(masterToggle).toBeChecked()
    await masterToggle.click()
    await expect(masterToggle).not.toBeChecked()
    expect((await page.evaluate(() => window.paperflow.getQuickTranslateSettings())).enabled).toBe(false)
    await settingsDialog.getByRole('button', { name: '关闭应用设置', exact: true }).click()

    await dragSelectTextInPage1(page, 'throughput')
    await page.waitForTimeout(350)
    await expect(popover).toHaveCount(0)
    await expect(trigger).toHaveCount(0)
  } finally {
    if (prevTestBase === undefined) {
      delete process.env.PAPERFLOW_TEST_LITERATURE_BASE
    } else {
      process.env.PAPERFLOW_TEST_LITERATURE_BASE = prevTestBase
    }
    if (app) await app.close().catch(() => {})
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
})
