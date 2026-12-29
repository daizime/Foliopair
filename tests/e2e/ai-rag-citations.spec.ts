import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { expect, test, type Locator } from '@playwright/test'
import { createTestData, launchApp } from './helpers'

async function makeSyntheticTwoPagePaper(filePath: string): Promise<void> {
  // 合成素材：供 F03 本地混合 RAG 检索、引用悬浮预览与跨页三态定位验证的合成双页学术 PDF
  const doc = await PDFDocument.create()
  doc.setTitle('Synthetic Distributed Locking Benchmark')
  const font = await doc.embedFont(StandardFonts.Helvetica)

  const page1 = doc.addPage([595, 842])
  page1.drawText('1. Introduction to Cooperative Locking', { x: 72, y: 760, size: 15, font })
  page1.drawText('Baseline protocols require multiple network round trips before releasing queued writers.', {
    x: 72,
    y: 660,
    size: 11,
    font
  })
  page1.drawText('Centralized lock managers suffer from severe tail latency under skewed RDMA workloads.', {
    x: 72,
    y: 260,
    size: 11,
    font
  })

  const page2 = doc.addPage([595, 842])
  page2.drawText('2. Piggybacked Queue Discovery', { x: 72, y: 760, size: 15, font })
  page2.drawText('To hide network latency, DecLock piggybacks a READ on FAA to obtain the full queue.', {
    x: 72,
    y: 440,
    size: 11,
    font
  })
  page2.drawText('When release leaves the queue empty, no explicit notification RPC is dispatched across NICs.', {
    x: 72,
    y: 180,
    size: 11,
    font
  })

  await writeFile(filePath, new Uint8Array(await doc.save()))
}

async function centerDeltaY(scrollEl: Locator, targetEl: Locator): Promise<number> {
  const [rootBox, targetBox] = await Promise.all([scrollEl.boundingBox(), targetEl.boundingBox()])
  if (!rootBox || !targetBox) return Number.POSITIVE_INFINITY
  const rootMidY = rootBox.y + rootBox.height / 2
  const targetMidY = targetBox.y + targetBox.height / 2
  return Math.abs(targetMidY - rootMidY)
}

async function waitForCenterDeltaBelow(scrollEl: Locator, targetEl: Locator, maxDeltaPx = 36): Promise<void> {
  await expect.poll(async () => centerDeltaY(scrollEl, targetEl), { timeout: 8000 }).toBeLessThanOrEqual(maxDeltaPx)
}

test('F03: 本地混合 SQLite RAG、译文直引/蓝箭头↖悬浮原文与点击居中放大、跨页三态定位与持久化（合成素材）', async () => {
  const dataDir = await createTestData()
  const pdfDir = await mkdtemp(join(tmpdir(), 'foliopair-f03-e2e-'))
  const pdfPath = join(pdfDir, 'Synthetic-DecLock-F03.pdf')
  await makeSyntheticTwoPagePaper(pdfPath)

  const chatSystemPrompts: string[] = []
  const chatPrompts: string[] = []
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method !== 'POST' || !reqUrl.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: string }>
        stream?: boolean
      }
      const messages = body.messages ?? []
      const joined = messages.map(m => m.content).join('\n')
      const systemMsg = messages.find(m => m.role === 'system')?.content ?? ''
      const lastUser = messages[messages.length - 1]?.content ?? ''

      // 翻译服务请求
      if (joined.includes('{"translations"')) {
        const lastBracket = joined.lastIndexOf('[')
        const rawBlocks = lastBracket >= 0 ? joined.slice(lastBracket) : '[]'
        const blocks = JSON.parse(rawBlocks) as Array<{ id: string; text: string }>
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    translations: blocks.map(item => ({
                      id: item.id,
                      text: `中文译文：${item.text}`
                    }))
                  })
                }
              }
            ]
          })
        )
        return
      }

      chatSystemPrompts.push(systemMsg)
      chatPrompts.push(lastUser)
      let reply = ''
      const refMatches = Array.from(lastUser.matchAll(/\[(R\d+)\]\s+\([^)]*·\s*P\.(\d+)[^)]*\)\n([^\n]+)/g))
      const p1Ref = refMatches.find(m => m[2] === '1' && /Centralized lock managers/i.test(m[3]))?.[1] ?? 'R1'
      const p2MainRef = refMatches.find(m => m[2] === '2' && /piggybacks a READ/i.test(m[3]))?.[1] ?? 'R2'

      if (lastUser.includes('Highlighted selection:')) {
        const p2TailRef = refMatches.find(m => /notification RPC/i.test(m[3]))?.[1] ?? refMatches[0]?.[1] ?? 'R1'
        reply = `选中句解读：当释放锁使队列为空时，“无需跨网卡发送显式通知 RPC”[${p2TailRef}]，用于省去不必要的网络通知。`
      } else {
        reply = [
          '## 核心机制总结',
          '',
          `1. 在偏斜 RDMA 负载下，集中式锁管理器会出现严重尾部延迟 [${p1Ref}]。`,
          `2. B 入队场景：B 就是**“第一个等待者”**[${p2MainRef}] → 在 FAA 上捎带 READ 获取完整队列。`
        ].join('\n\n')
      }

      if (body.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        })
        const mid = Math.floor(reply.length / 2)
        for (const piece of [reply.slice(0, mid), reply.slice(mid)]) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
        }
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: reply } }]
        })
      )
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  let running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  running.page.on('pageerror', err => failures.push(err.message))

  try {
    let { app, page } = running

    // 1. 配置本地 Mock API，并导入合成双页 PDF（保持双栏初始适宽状态，不预设 200%）
    await page.getByRole('button', { name: '翻译设置', exact: true }).click()
    await page.getByLabel('API Base URL', { exact: true }).fill(baseUrl)
    await page.getByLabel('API 模型名称', { exact: true }).fill('mock-rag-chat')
    await page.getByLabel('API Key', { exact: true }).fill('sk-f03-test-123456')
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
    }, [pdfPath])
    await page.getByRole('button', { name: '导入 PDF', exact: true }).click()
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })

    const modeGroup = page.getByRole('group', { name: '视图模式', exact: true })
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    const preview = page.getByRole('dialog', { name: '预译当前阅读位置？' })
    await expect(preview).toContainText('第 1、2 页')
    await expect(preview).toContainText(new URL(baseUrl).origin)
    await preview.getByRole('button', { name: '同意并预译本次页码' }).click()
    const zoomOut = page.getByTestId('zoom-level')
    const zoomOutBtn = page.getByRole('button', { name: '缩小', exact: true })
    const fitWidthBtn = page.getByRole('button', { name: '适合宽度', exact: true })
    const pdfScroll = page.locator('.pdf-scroll')
    const transScroll = page.locator('.translation-scroll')
    await expect(page.locator('.translation-page[data-page-number="1"] .translation-overlay-sentence').first()).toBeVisible({
      timeout: 20000
    })

    // 预翻译第 2 页以验证跨页双栏/纯译文对正式中文译文的同步框选与居中
    await page.locator('.pdf-page[data-page-number="2"]').scrollIntoViewIfNeeded()
    await expect(page.locator('.translation-page[data-page-number="2"] .translation-overlay-sentence').first()).toBeVisible({
      timeout: 20000
    })

    // 回到第 1 页顶部，确认双栏初始适宽 <= 115%
    await pdfScroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'auto' }))
    await transScroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'auto' }))
    await expect.poll(async () => pdfScroll.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(5)
    await expect.poll(async () => Number.parseInt(await zoomOut.innerText(), 10), { timeout: 8000 }).toBeLessThanOrEqual(115)

    // 2. 打开 AI 对话，发起全篇总结请求 -> 验证目标语言约束与两种引用渲染（吸收直引 [R#]、参考句尾 ↖ SVG）
    await page.getByTestId('ai-chat-toggle').click()
    await expect(page.getByTestId('ai-chat-widget')).toBeVisible()
    await page.getByTestId('ai-chat-input').fill('请总结整篇论文的核心方法与结论')
    await page.getByTestId('ai-chat-send-btn').click()

    const firstAssistantMsg = page.getByTestId('ai-chat-msg-assistant').first()
    await expect(firstAssistantMsg).toContainText('核心机制总结', { timeout: 15000 })
    expect(chatSystemPrompts[0]).toContain('简体中文')
    expect(chatSystemPrompts[0]).toContain('proper nouns')
    expect(chatSystemPrompts[0]).toContain('↖')
    expect(chatPrompts[0]).toContain('P.1')
    expect(chatPrompts[0]).toContain('P.2')

    const quoteButtons = firstAssistantMsg.locator('[data-testid="ai-citation-quote"]')
    await expect(quoteButtons).toHaveCount(1)
    const quoteBtn = quoteButtons.first()
    await expect(quoteBtn).toContainText('“第一个等待者”')
    const quoteRefId = await quoteBtn.getAttribute('data-citation-ref')
    expect(quoteRefId).toBeTruthy()
    await expect(firstAssistantMsg.getByTestId(`ai-citation-badge-${quoteRefId}`)).toHaveCount(0)

    const badges = firstAssistantMsg.locator('[data-testid^="ai-citation-badge-"]')
    await expect(badges).toHaveCount(1)
    const badgeP1 = badges.first()
    const badgeRefId = await badgeP1.getAttribute('data-citation-ref')
    expect(badgeRefId).toBeTruthy()
    expect(badgeRefId).not.toBe(quoteRefId)
    await expect(badgeP1.locator('svg')).toHaveCount(1)
    expect((await badgeP1.innerText()).trim()).toBe('')

    // 3. 鼠标悬浮双引号译文直引与 ↖ 标识 -> 均弹出图 2 悬浮窗显示英文原文与底部“跳转到[R#] · 第 N 页”，且零像素占位
    const readMetrics = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-testid="ai-chat-messages"]')!
        const bubble = document.querySelector('[data-testid="ai-chat-msg-assistant"]')!
        return {
          scrollHeight: box.scrollHeight,
          bubbleHeight: bubble.getBoundingClientRect().height
        }
      })

    const beforeQuoteHover = await readMetrics()
    await quoteBtn.hover()
    const popover = page.getByTestId('ai-citation-popover')
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(popover).toContainText('piggybacks a READ on FAA')
    await expect(popover).toContainText(`跳转到[${quoteRefId}] · 第 2 页`)
    const afterQuoteHover = await readMetrics()
    expect(Math.abs(afterQuoteHover.scrollHeight - beforeQuoteHover.scrollHeight)).toBeLessThanOrEqual(1)
    expect(Math.abs(afterQuoteHover.bubbleHeight - beforeQuoteHover.bubbleHeight)).toBeLessThanOrEqual(1)

    await page.mouse.move(4, 4)
    await expect(popover).toHaveCount(0)

    const beforeBadgeHover = await readMetrics()
    await badgeP1.hover()
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(popover).toContainText('Centralized lock managers suffer from severe tail latency')
    await expect(popover).toContainText(`跳转到[${badgeRefId}] · 第 1 页`)
    const afterBadgeHover = await readMetrics()
    expect(Math.abs(afterBadgeHover.scrollHeight - beforeBadgeHover.scrollHeight)).toBeLessThanOrEqual(1)
    expect(Math.abs(afterBadgeHover.bubbleHeight - beforeBadgeHover.bubbleHeight)).toBeLessThanOrEqual(1)

    await page.mouse.move(4, 4)
    await expect(popover).toHaveCount(0)

    // 4. 双栏锁定模式（从初始适宽）：悬浮译文直引并点击图 2 浮窗 -> 跨页跳到第 2 页，自动适度放大并同步居中框选双侧
    const lockBtn = page.getByRole('button', { name: '滚动同步锁定', exact: true })
    await expect(lockBtn).toHaveAttribute('aria-pressed', 'true')
    const dualInitialZoom = Number.parseInt(await zoomOut.innerText(), 10)
    await quoteBtn.hover()
    await expect(popover).toBeVisible({ timeout: 5000 })
    await popover.click()

    await expect
      .poll(async () => Number.parseInt(await zoomOut.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(dualInitialZoom + 5)
    const leftHighlightP2 = page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight').first()
    const rightHighlightP2 = page.locator('.translation-page[data-page-number="2"] .translation-overlay-sentence.is-active').first()
    await expect(leftHighlightP2).toBeVisible({ timeout: 10000 })
    await expect(rightHighlightP2).toBeVisible({ timeout: 10000 })
    await waitForCenterDeltaBelow(pdfScroll, leftHighlightP2)
    await waitForCenterDeltaBelow(transScroll, rightHighlightP2)

    // 5. 双栏未锁定模式：回到第 1 页并恢复适宽 -> 点击第 2 页直引与 ↖，仅原文框选放大并居中，译文侧绝不滚动或框选
    await lockBtn.click()
    await expect(lockBtn).toHaveAttribute('aria-pressed', 'false')
    await pdfScroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'auto' }))
    await transScroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'auto' }))
    await page.locator('.pdf-page[data-page-number="1"]').click({ position: { x: 8, y: 8 } })
    await expect(page.locator('.pdf-sentence-highlight')).toHaveCount(0)
    await expect(page.locator('.translation-overlay-sentence.is-active')).toHaveCount(0)
    await fitWidthBtn.click()
    await expect.poll(async () => Number.parseInt(await zoomOut.innerText(), 10), { timeout: 8000 }).toBeLessThanOrEqual(115)
    const unlockedInitialZoom = Number.parseInt(await zoomOut.innerText(), 10)

    await quoteBtn.click()
    await expect
      .poll(async () => Number.parseInt(await zoomOut.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(unlockedInitialZoom + 5)
    await expect(leftHighlightP2).toBeVisible({ timeout: 10000 })
    await waitForCenterDeltaBelow(pdfScroll, leftHighlightP2)
    await page.waitForTimeout(250)
    expect(await transScroll.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(4)
    await expect(page.locator('.translation-overlay-sentence.is-active, .translation-mirror-sentence.is-active')).toHaveCount(0)

    await badgeP1.click()
    const leftHighlightP1 = page.locator('.pdf-page[data-page-number="1"] .pdf-sentence-highlight').first()
    await expect(leftHighlightP1).toBeVisible({ timeout: 10000 })
    await waitForCenterDeltaBelow(pdfScroll, leftHighlightP1)
    expect(await transScroll.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(4)
    await expect(page.locator('.translation-overlay-sentence.is-active, .translation-mirror-sentence.is-active')).toHaveCount(0)

    // 6. 原文单栏模式：缩回 100% 浏览态，点击 ↖ -> 自动适度放大并居中第 1 页原文，且整句不左右溢出
    await modeGroup.getByRole('button', { name: '原文', exact: true }).click()
    for (let i = 0; i < 16; i += 1) {
      if (Number.parseInt(await zoomOut.innerText(), 10) <= 105) break
      await zoomOutBtn.click()
    }
    const sourceInitialZoom = Number.parseInt(await zoomOut.innerText(), 10)
    expect(sourceInitialZoom).toBeLessThanOrEqual(105)
    await pdfScroll.evaluate(el => el.scrollTo({ top: 0, behavior: 'auto' }))

    await badgeP1.click()
    await expect
      .poll(async () => Number.parseInt(await zoomOut.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(sourceInitialZoom + 15)
    expect(Number.parseInt(await zoomOut.innerText(), 10)).toBeLessThanOrEqual(190)
    await expect(leftHighlightP1).toBeVisible({ timeout: 10000 })
    await waitForCenterDeltaBelow(pdfScroll, leftHighlightP1)
    const [srcRootBox, srcHiBox] = await Promise.all([pdfScroll.boundingBox(), leftHighlightP1.boundingBox()])
    expect(srcRootBox).not.toBeNull()
    expect(srcHiBox).not.toBeNull()
    expect(srcHiBox!.x).toBeGreaterThanOrEqual(srcRootBox!.x - 2)
    expect(srcHiBox!.x + srcHiBox!.width).toBeLessThanOrEqual(srcRootBox!.x + srcRootBox!.width + 2)

    // 7. 译文单栏模式：缩回 100% 并滚至第 2 页底部，点击第 1 页 ↖ -> 自动跳回第 1 页译文、适度放大并居中框选
    await modeGroup.getByRole('button', { name: '译文', exact: true }).click()
    for (let i = 0; i < 16; i += 1) {
      if (Number.parseInt(await zoomOut.innerText(), 10) <= 105) break
      await zoomOutBtn.click()
    }
    const transInitialZoom = Number.parseInt(await zoomOut.innerText(), 10)
    expect(transInitialZoom).toBeLessThanOrEqual(105)
    await transScroll.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'auto' }))

    await badgeP1.click()
    await expect
      .poll(async () => Number.parseInt(await zoomOut.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(transInitialZoom + 15)
    const rightHighlightP1 = page.locator('.translation-page[data-page-number="1"] .translation-overlay-sentence.is-active').first()
    await expect(rightHighlightP1).toBeVisible({ timeout: 10000 })
    await waitForCenterDeltaBelow(transScroll, rightHighlightP1)

    // 8. 划选句子后在 AI 对话中解释（中文直引 + 悬停图 2 原文预览）并持久化验证
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await expect(lockBtn).toHaveAttribute('aria-pressed', 'false')
    await lockBtn.click()
    await expect(lockBtn).toHaveAttribute('aria-pressed', 'true')

    // 高倍率的屏外页可能未预绘。先滚至实际页面，再在已绘制的文字层内定位句子。
    const tailPage = page.locator('.pdf-page[data-page-number="2"]')
    await tailPage.scrollIntoViewIfNeeded()
    await expect(tailPage).toHaveAttribute('data-rendered', 'true')
    const tailSpan = page
      .locator('.pdf-page[data-page-number="2"] .textLayer span')
      .filter({ hasText: 'notification RPC' })
      .first()
    await tailSpan.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'start', behavior: 'auto' }))
    await expect(tailSpan).toBeVisible({ timeout: 10000 })
    const [pdfScrollBox, tailBox] = await Promise.all([pdfScroll.boundingBox(), tailSpan.boundingBox()])
    if (!pdfScrollBox || !tailBox) throw new Error('missing bounding box for tailSpan drag')
    const startX = Math.max(pdfScrollBox.x + 8, tailBox.x + 4)
    const endX = Math.min(pdfScrollBox.x + pdfScrollBox.width - 8, tailBox.x + tailBox.width - 4, startX + 160)
    await page.mouse.move(startX, tailBox.y + tailBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(endX, tailBox.y + tailBox.height / 2, { steps: 6 })
    await page.mouse.up()

    await page.getByTestId('companion-ask-ai-btn').click()
    await expect(page.getByTestId('ai-chat-explain-quote-btn')).toBeVisible()
    await page.getByTestId('ai-chat-explain-quote-btn').click()

    const secondAssistantMsg = page.getByTestId('ai-chat-msg-assistant').nth(1)
    await expect(secondAssistantMsg).toContainText('无需跨网卡发送显式通知 RPC', { timeout: 15000 })
    const secondQuote = secondAssistantMsg.locator('[data-testid="ai-citation-quote"]').first()
    await expect(secondQuote).toBeVisible()
    await expect(secondAssistantMsg.locator('[data-testid^="ai-citation-badge-"]')).toHaveCount(0)
    await secondQuote.hover()
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(popover).toContainText('notification RPC')
    await page.mouse.move(4, 4)
    await expect(popover).toHaveCount(0)

    // 重启应用，验证持久化 citations_json 下译文直引悬停原文预览与点击居中放大依然可用
    await expect(page.getByRole('spinbutton', { name: '当前页码' })).toHaveValue('2')
    await app.close()
    running = await launchApp(dataDir, { deviceScaleFactor: 1 })
    ;({ app, page } = running)
    page.on('pageerror', err => failures.push(err.message))

    // 恢复第 2 页后先手动翻回第 1 页，不能依赖预绘屏外页。随后再验证引用跨页跳转。
    const restoredPage = page.getByRole('spinbutton', { name: '当前页码' })
    await expect(restoredPage).toHaveValue('2', { timeout: 30000 })
    await expect(page.locator('.pdf-page[data-page-number="2"]')).toHaveAttribute('data-rendered', 'true')
    await page.getByRole('button', { name: '上一页', exact: true }).click()
    await expect(restoredPage).toHaveValue('1')
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toBeInViewport()
    await page.getByTestId('ai-chat-toggle').click()
    const persistedQuote = page.getByTestId('ai-chat-msg-assistant').first().locator('[data-testid="ai-citation-quote"]').first()
    await expect(persistedQuote).toBeVisible({ timeout: 10000 })
    await persistedQuote.hover()
    const persistedPopover = page.getByTestId('ai-citation-popover')
    await expect(persistedPopover).toBeVisible({ timeout: 5000 })
    await expect(persistedPopover).toContainText('piggybacks a READ on FAA')
    await persistedPopover.click()
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight').first()).toBeVisible({
      timeout: 15000
    })
    await expect(restoredPage).toHaveValue('2')

    expect(failures).toEqual([])
  } finally {
    await running.app.close().catch(() => {})
    await rm(pdfDir, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('AI 对话发送后保持静止等待生成完成再将 AI 回复首行居中，停止生成保留并支持重发', async () => {
  const dataDir = await createTestData()
  let chatAttempt = 0
  let releaseFirstReply: (() => void) | undefined
  const firstReplyGate = new Promise<void>(resolve => {
    releaseFirstReply = resolve
  })
  let releaseSecondMidChunks: (() => void) | undefined
  const secondMidChunksGate = new Promise<void>(resolve => {
    releaseSecondMidChunks = resolve
  })
  let releaseSecondDone: (() => void) | undefined
  const secondDoneGate = new Promise<void>(resolve => {
    releaseSecondDone = resolve
  })

  const tallTurn1Reply = [
    '这是第一条完整回答首行。',
    ...Array.from({ length: 16 }, (_, idx) => `第 ${idx + 2} 段研究分析：用于扩展对话高度以测试流式期间视口保持静止。`)
  ].join('\n\n')

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method !== 'POST' || !reqUrl.pathname.endsWith('/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', async () => {
      chatAttempt += 1
      const currentAttempt = chatAttempt
      if (currentAttempt === 1) {
        await firstReplyGate
      }

      if (currentAttempt === 2) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        })
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '第二轮流式回答首行：生成完成后本行应居中在对话窗口正中央。\n\n' } }] })}\n\n`
        )
        await secondMidChunksGate
        const tailText = Array.from(
          { length: 14 },
          (_, idx) => `流式追加段落 ${idx + 1}：Token 输出过程中不应把窗口强行拉到底部。`
        ).join('\n\n')
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: tailText } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '\n\n[流式尾部标记]' } }] })}\n\n`)
        await secondDoneGate
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      if (currentAttempt === 3) {
        // 挂起第 3 次请求的流式响应，等待测试点击“停止生成”触发中断
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '正在生成中的回复片段…' } }] })}\n\n`)
        const timer = setTimeout(() => {
          res.write('data: [DONE]\n\n')
          res.end()
        }, 15000)
        req.on('close', () => clearTimeout(timer))
        return
      }

      const reply = currentAttempt === 1 ? tallTurn1Reply : '这是重发后的完整回答。'
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  const running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  running.page.on('pageerror', err => failures.push(err.message))

  try {
    const { page } = running
    await page.getByRole('button', { name: '翻译设置', exact: true }).click()
    await page.getByLabel('API Base URL', { exact: true }).fill(baseUrl)
    await page.getByLabel('API 模型名称', { exact: true }).fill('mock-user-visibility')
    await page.getByLabel('API Key', { exact: true }).fill('sk-user-msg-visible-123')
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await page.getByTestId('ai-chat-toggle').click()
    await expect(page.getByTestId('ai-chat-widget')).toBeVisible()
    await expect(page.locator('.ai-chat-empty')).toBeVisible()

    // 1. 发送第 1 句话（后端挂起）：空态立刻消失，用户消息气泡立即出现且位于等待气泡上方
    const q1 = '请先说明研究假设是什么？'
    await page.getByTestId('ai-chat-input').fill(q1)
    await page.getByTestId('ai-chat-send-btn').click()

    await expect(page.locator('.ai-chat-empty')).toHaveCount(0)
    const userMsgs = page.getByTestId('ai-chat-msg-user')
    await expect(userMsgs).toHaveCount(1)
    await expect(userMsgs.first()).toContainText(q1)
    await expect(userMsgs.first()).toContainText('发送中…')
    const stopBtn = page.getByTestId('ai-chat-stop-inline-btn')
    await expect(stopBtn).toBeVisible()

    const [userBox, stopBox] = await Promise.all([userMsgs.first().boundingBox(), stopBtn.boundingBox()])
    expect(userBox).not.toBeNull()
    expect(stopBox).not.toBeNull()
    expect(userBox!.height).toBeGreaterThan(16)
    expect(userBox!.y).toBeLessThan(stopBox!.y)

    // 放行第 1 条长回答 -> 对话列表产生充足滚动高度
    releaseFirstReply?.()
    await expect(page.getByTestId('ai-chat-msg-assistant').first()).toContainText('第 17 段研究分析', {
      timeout: 15000
    })
    await expect(userMsgs).toHaveCount(1)
    await expect(userMsgs.first()).toContainText(q1)
    await expect(userMsgs.first()).toContainText('我')

    // 2. 发送第 2 句话：Token 流式输出阶段窗口保持静止不动，完成后将 AI 回复第 1 行居中于窗口正中央
    const q2 = '流式输出期间不要把我往上顶走好吗？'
    await page.getByTestId('ai-chat-input').fill(q2)
    await page.getByTestId('ai-chat-send-btn').click()

    const messagesContainer = page.getByTestId('ai-chat-messages')
    const streamingBubble = page.getByTestId('ai-chat-streaming-bubble')
    await expect(userMsgs).toHaveCount(2)
    await expect(userMsgs.nth(1)).toContainText(q2)
    await expect(streamingBubble).toContainText('第二轮流式回答首行', { timeout: 10000 })
    await page.waitForTimeout(100)

    const scrollTopStartStream = await messagesContainer.evaluate(el => el.scrollTop)
    releaseSecondMidChunks?.()
    await expect(streamingBubble).toContainText('[流式尾部标记]', { timeout: 10000 })
    await page.waitForTimeout(150)
    const scrollTopDuringStream = await messagesContainer.evaluate(el => el.scrollTop)
    expect(Math.abs(scrollTopDuringStream - scrollTopStartStream)).toBeLessThanOrEqual(2)

    // 放行流式结束 -> 完成后自动平滑移动到 AI 第 2 条回复的第一行并居中在容器正中央
    releaseSecondDone?.()
    const secondAssistant = page.getByTestId('ai-chat-msg-assistant').nth(1)
    await expect(secondAssistant).toContainText('[流式尾部标记]', { timeout: 15000 })

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const container = document.querySelector<HTMLElement>('[data-testid="ai-chat-messages"]')
            const bubbles = document.querySelectorAll<HTMLElement>('[data-testid="ai-chat-msg-assistant"]')
            const bubble = bubbles[1]
            if (!container || !bubble) return Number.POSITIVE_INFINITY
            const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT, {
              acceptNode(node) {
                const parent = node.parentElement
                if (!parent || parent.closest('.ai-chat-bubble__meta, .ai-chat-bubble__quote')) {
                  return NodeFilter.FILTER_REJECT
                }
                return /\S/.test(node.textContent ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
              }
            })
            const firstText = walker.nextNode()
            if (!firstText) return Number.POSITIVE_INFINITY
            const raw = firstText.textContent ?? ''
            const start = raw.search(/\S/)
            const range = document.createRange()
            range.setStart(firstText, start)
            range.setEnd(firstText, Math.min(raw.length, start + 12))
            const lineRect = range.getClientRects()[0]
            if (!lineRect) return Number.POSITIVE_INFINITY
            const containerRect = container.getBoundingClientRect()
            const containerMidY = containerRect.top + containerRect.height / 2
            const firstLineMidY = lineRect.top + lineRect.height / 2
            return Math.abs(firstLineMidY - containerMidY)
          }),
        { timeout: 6000 }
      )
      .toBeLessThanOrEqual(24)

    // 3. 发送第 3 句话并在流式途中点击「停止生成」：用户说的话依然留在聊天记录里，且可点击「重发」
    const q3 = '如果提前停止，这句话还会显示吗？'
    await page.getByTestId('ai-chat-input').fill(q3)
    await page.getByTestId('ai-chat-send-btn').click()

    await expect(userMsgs).toHaveCount(3)
    await expect(userMsgs.nth(2)).toContainText(q3)
    await expect(streamingBubble).toContainText('正在生成中的回复片段', { timeout: 10000 })

    await stopBtn.click()
    await expect(stopBtn).toHaveCount(0, { timeout: 10000 })
    await expect(userMsgs).toHaveCount(3)
    await expect(userMsgs.nth(2)).toContainText(q3)
    await expect(userMsgs.nth(2)).toContainText('已停止生成')

    await page.getByTestId('ai-chat-retry-failed-btn').click()
    await expect(page.getByTestId('ai-chat-msg-assistant').nth(2)).toContainText('这是重发后的完整回答。', {
      timeout: 15000
    })
    await expect(userMsgs).toHaveCount(3)
    await expect(userMsgs.nth(2)).toContainText(q3)

    expect(failures).toEqual([])
  } finally {
    await running.app.close().catch(() => {})
    await rm(dataDir, { recursive: true, force: true })
    server.closeAllConnections?.()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
