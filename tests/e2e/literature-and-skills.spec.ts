import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { expect, test, type ElectronApplication } from '@playwright/test'
import { readZipBuffer } from '../../src/main/services/zip-archive'
import layoutManifest from '../fixtures/verification/layout-analysis/manifest.json'
import { createTestData, launchApp } from './helpers'

async function expectOnlyMainWindow(app: ElectronApplication): Promise<void> {
  // Playwright 会将内嵌 WebContentsView 也记作页面。直接验证原生窗口和主页面地址。
  expect(await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map(win => win.webContents.getURL())
  )).toEqual(['app://bundle/index.html'])
}

async function makeSyntheticPdfBuffer(label: string): Promise<Uint8Array> {
  // 合成素材：供网页直开、403 认证下载与 AI 推荐卡片验证的合成单页 PDF
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([595, 842])
  page.drawText(label, { x: 48, y: 760, size: 16, font })
  page.drawText('Synthetic PDF fixture for Foliopair E2E verification.', { x: 48, y: 726, size: 12, font })
  return doc.save()
}

test('网页链接直开与临时阅览、403 自动转隔离认证、AI 对话内相关论文推荐卡片，以及 FOCUS 总结与原生 .pptx 导出', async () => {
  const samplePdfBytes = await readFile(
    resolve('tests/fixtures/verification/layout-analysis', layoutManifest.file.name)
  )
  const paywallPdfBytes = Buffer.from(await makeSyntheticPdfBuffer('Paywall Authenticated Study (Synthetic)'))
  const paywallCardPdfBytes = Buffer.from(await makeSyntheticPdfBuffer('Paywall Card Queue Study (Synthetic)'))
  const cookieReusePdfBytes = Buffer.from(await makeSyntheticPdfBuffer('Cookie Reused Silent Import (Synthetic)'))
  const aiRecommendedOaBytes = Buffer.from(await makeSyntheticPdfBuffer('AI Recommended OA Benchmark (Synthetic)'))

  const skillPrompts: string[] = []
  const pdfHops: string[] = []
  let paywallDirectHit403 = false
  let paywallAuthCookieIssued = false
  let paywallAuthPdfDownloaded = false
  let paywallCardAuthDownloaded = false
  let cookieReuseHits = 0

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')

    if (reqUrl.pathname === '/favicon.ico') {
      res.writeHead(404)
      res.end()
      return
    }

    if (reqUrl.pathname === '/pdfs/oa-sample.pdf') {
      pdfHops.push(reqUrl.pathname)
      res.writeHead(302, { Location: '/pdfs/oa-sample-body.pdf' })
      res.end()
      return
    }

    if (reqUrl.pathname === '/pdfs/oa-sample-body.pdf') {
      pdfHops.push(reqUrl.pathname)
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': String(samplePdfBytes.length) })
      res.end(samplePdfBytes)
      return
    }

    if (reqUrl.pathname === '/pdfs/ai-rec-oa.pdf') {
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': String(aiRecommendedOaBytes.length) })
      res.end(aiRecommendedOaBytes)
      return
    }

    if (reqUrl.pathname === '/paywall/paper') {
      const ua = String(req.headers['user-agent'] ?? '')
      if (ua === 'Foliopair (Academic Reader)') {
        paywallDirectHit403 = true
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Institutional authentication required (HTTP 403)')
        return
      }
      paywallAuthCookieIssued = true
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'foliopair_mock_auth=verified; Path=/'
      })
      res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>Synthetic Publisher Portal</title></head>
<body>
  <p>Verifying institutional session...</p>
  <script>setTimeout(function(){ window.location.href = '/paywall/paper.pdf'; }, 60);</script>
</body>
</html>`)
      return
    }

    if (reqUrl.pathname === '/paywall/paper.pdf') {
      const cookie = String(req.headers.cookie ?? '')
      if (!cookie.includes('foliopair_mock_auth=verified')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Missing auth cookie')
        return
      }
      paywallAuthPdfDownloaded = true
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': String(paywallPdfBytes.length)
      })
      res.end(paywallPdfBytes)
      return
    }

    if (reqUrl.pathname === '/paywall/card-paper') {
      const cookie = String(req.headers.cookie ?? '')
      const fetchMode = String(req.headers['sec-fetch-mode'] ?? '')
      if (!cookie.includes('foliopair_card_auth=verified') && fetchMode !== 'navigate') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Card paper paywall 403')
        return
      }
      if (!cookie.includes('foliopair_card_auth=verified')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'foliopair_card_auth=verified; Path=/'
        })
        res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>Card Portal</title></head>
<body>
  <p>Verifying card session...</p>
  <script>setTimeout(function(){ window.location.href = '/paywall/card-paper.pdf'; }, 180);</script>
</body>
</html>`)
        return
      }
      res.writeHead(302, { Location: '/paywall/card-paper.pdf' })
      res.end()
      return
    }

    if (reqUrl.pathname === '/paywall/card-paper.pdf') {
      const cookie = String(req.headers.cookie ?? '')
      if (!cookie.includes('foliopair_card_auth=verified')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Missing card auth cookie')
        return
      }
      paywallCardAuthDownloaded = true
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': String(paywallCardPdfBytes.length)
      })
      res.end(paywallCardPdfBytes)
      return
    }

    if (reqUrl.pathname === '/paywall/cookie-reuse.pdf') {
      const cookie = String(req.headers.cookie ?? '')
      if (!cookie.includes('foliopair_mock_auth=verified')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Requires persisted auth cookie')
        return
      }
      cookieReuseHits += 1
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': String(cookieReusePdfBytes.length)
      })
      res.end(cookieReusePdfBytes)
      return
    }

    if (reqUrl.pathname === '/openalex/works') {
      const q = (reqUrl.searchParams.get('search') ?? '').toLowerCase()
      if (q.includes('verified oa layout benchmark')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W_REC_OA',
                doi: 'https://doi.org/10.1000/rec-oa',
                title: 'Verified OA Layout Benchmark on Scholarly Reading',
                publication_year: 2025,
                cited_by_count: 142,
                open_access: { is_oa: true, oa_url: `${serverOrigin}/pdfs/ai-rec-oa.pdf` },
                best_oa_location: {
                  pdf_url: `${serverOrigin}/pdfs/ai-rec-oa.pdf`,
                  landing_page_url: `${serverOrigin}/landing/rec-oa`,
                  source: { display_name: 'IEEE Trans. Document AI' }
                },
                authorships: [{ author: { display_name: 'Linus Scholar' } }]
              }
            ]
          })
        )
        return
      }
      if (q.includes('paywalled disaggregated coordination')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W_REC_PW',
                doi: 'https://doi.org/10.1000/rec-paywall',
                title: 'Paywalled Disaggregated Coordination Study',
                publication_year: 2024,
                cited_by_count: 37,
                open_access: { is_oa: false },
                best_oa_location: null,
                primary_location: {
                  landing_page_url: `${serverOrigin}/paywall/card-paper`,
                  pdf_url: null,
                  source: { display_name: 'ACM SIGMOD (Paywall)' }
                },
                authorships: [{ author: { display_name: 'Grace Analyst' } }]
              }
            ]
          })
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ results: [] }))
      return
    }

    if (reqUrl.pathname === '/arxiv/api/query') {
      res.writeHead(200, { 'Content-Type': 'application/atom+xml' })
      res.end('<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>')
      return
    }

    if (req.method === 'POST' && reqUrl.pathname.endsWith('/chat/completions')) {
      const chunks: Buffer[] = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const body = JSON.parse(raw || '{}') as { messages?: Array<{ role: string; content: string }> }
        const joined = (body.messages ?? []).map(m => m.content).join('\n')
        skillPrompts.push(joined)

        let reply = '常规回答'
        let useSse = false
        if (joined.includes('{"translations"')) {
          const lastBracket = joined.lastIndexOf('[')
          const rawBlocks = lastBracket >= 0 ? joined.slice(lastBracket) : '[]'
          const blocks = JSON.parse(rawBlocks) as Array<{ id: string; text: string }>
          reply = JSON.stringify({
            translations: blocks.map(item => ({ id: item.id, text: `自动预译：${item.text.slice(0, 16)}` }))
          })
        } else if (joined.includes('scholarly related-paper recommender')) {
          reply = JSON.stringify({
            topicSummary: '聚焦双栏学术文献版面建模与并发协调对比（合成推荐）',
            papers: [
              {
                title: 'Verified OA Layout Benchmark on Scholarly Reading',
                authors: ['Linus Scholar'],
                year: 2025,
                venue: 'IEEE Trans. Document AI',
                doi: '',
                arxivId: '',
                url: `${serverOrigin}/pdfs/ai-rec-oa.pdf`,
                reason: '提供确定性双栏基准集，与当前文献版面解析思路互补。'
              },
              {
                title: 'Paywalled Disaggregated Coordination Study',
                authors: ['Grace Analyst'],
                year: 2024,
                venue: 'ACM SIGMOD',
                doi: '',
                arxivId: '',
                url: '',
                reason: '闭源会议论文，点击后需走自动认证窗口核验获取。'
              },
              {
                title: 'Nonexistent Hallucinated Paper 2099',
                authors: ['Phantom Author'],
                year: 2099,
                venue: 'NowhereConf',
                doi: '',
                arxivId: '',
                url: `${serverOrigin}/pdfs/invented.pdf`,
                reason: '用于验证未核验条目的真实性警告标识。'
              }
            ]
          })
        } else if (joined.includes('FOCUS')) {
          useSse = true
          reply =
            '## FOCUS 深度总结\n\n### 1. 核心问题\n双栏学术文献坐标对齐与跨栏复现。\n\n| 指标 | 基线 | 本文 |\n| --- | --- | --- |\n| 漂移误差 | 12px | **0 px** |\n\n### 2. 定量结论\n- 缩放倍率保持 100% 未缩放坐标稳定性。'
        } else if (joined.includes('academic presentation designer')) {
          reply = JSON.stringify({
            deckTitle: '确定性双栏版面流水线汇报',
            subtitle: '组会论文精读 PPT',
            authors: 'PaperFlow Research Team',
            slides: [
              {
                title: '确定性双栏版面流水线',
                subtitle: '组会汇报 · 2025',
                layout: 'cover',
                bullets: ['会议/期刊：PaperFlow Benchmark', '核心议题：双栏阅读与句级对齐'],
                speakerNotes: '开场介绍本文解决的核心痛点。'
              },
              {
                title: '关键实验与对齐指标',
                layout: 'metrics',
                metrics: [
                  { value: '0 px', label: '纵向漂移误差', detail: '坐标箱严格锁定' },
                  { value: '100%', label: '跨栏句子召回', detail: 'Reading Order 重排' }
                ],
                takeaway: '实现稳定无漂移的双栏对照体验。',
                speakerNotes: '重点强调两个核心定量指标。'
              },
              {
                title: '总结与讨论 (Q&A)',
                layout: 'closing',
                bullets: ['结构化抽取保障复现', '后续可拓展更多图表识别'],
                takeaway: '谢谢各位老师与同学！',
                speakerNotes: '欢迎提问交流。'
              }
            ]
          })
        }

        if (useSse) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache'
          })
          const mid = Math.floor(reply.length / 2)
          const parts = [reply.slice(0, mid), reply.slice(mid)]
          for (const chunk of parts) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`)
          }
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'chatcmpl-lit-skills',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }]
          })
        )
      })
      return
    }

    res.writeHead(404)
    res.end()
  })

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()))
  const addr = server.address() as { port: number }
  const serverOrigin = `http://127.0.0.1:${addr.port}`

  const prevTestLitEnv = process.env.PAPERFLOW_TEST_LITERATURE_BASE
  process.env.PAPERFLOW_TEST_LITERATURE_BASE = serverOrigin

  const exportDir = await mkdtemp(join(tmpdir(), 'paperflow-skill-export-'))
  const dataDir = await createTestData()
  const running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  running.page.on('pageerror', err => failures.push(err.message))

  try {
    const { app, page } = running

    // 1. 确认左上角「AI 搜文献」按钮已移除，配置 OpenAI 兼容端点
    await expect(page.getByTestId('open-literature-search-btn')).toHaveCount(0)
    await page.getByRole('button', { name: '翻译设置', exact: true }).click()
    await page.getByLabel('API Base URL', { exact: true }).fill(`${serverOrigin}/v1`)
    await page.getByLabel('API 模型名称', { exact: true }).fill('mock-skill-v1')
    await page.getByLabel('API Key', { exact: true }).fill('sk-skill-e2e-123456')
    await page.getByRole('button', { name: '保存设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // 2. 通过「+ 链接」以开放获取直连打开 PDF 进行临时阅览 -> 验证底部当前查看区显示临时条目 -> 一键收入文献库
    await page.getByTestId('open-web-pdf-btn').click()
    await expect(page.getByTestId('web-pdf-modal')).toBeVisible()
    await page.getByTestId('web-pdf-url-input').fill(`${serverOrigin}/pdfs/oa-sample.pdf`)
    await page.getByTestId('web-pdf-open-temp-btn').click()

    await expect(page.getByTestId('web-pdf-modal')).toHaveCount(0, { timeout: 15000 })
    expect(pdfHops).toEqual(['/pdfs/oa-sample.pdf', '/pdfs/oa-sample-body.pdf'])
    // 临时阅览操作已融入顶部标签栏工具区，不再额外占据独立大横幅高度
    await expect(page.getByTestId('pdf-tab-strip').getByTestId('temp-doc-banner')).toBeVisible()
    await expect(page.getByTestId('current-viewing-section')).toContainText('临时阅览 (1)')
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 20000
    })

    // 收入正式文献库：保持打开不闪烁并移除临时操作按钮
    await page.getByTestId('temp-banner-promote-btn').click()
    await expect(page.getByTestId('temp-doc-banner')).toHaveCount(0, { timeout: 10000 })
    await expect(page.getByTestId('current-temp-subsection')).toHaveCount(0)
    await expect(page.locator('.library-folder-tree')).toContainText('1')

    // 3. 粘贴遇到 HTTP 403 的付费墙链接：全程留在主窗口内嵌 WebContentsView（零多余独立弹窗），捕获后无缝切换为 PDF 阅读
    await page.getByTestId('open-web-pdf-btn').click()
    await expect(page.getByTestId('web-pdf-modal')).toBeVisible()
    await page.getByTestId('web-pdf-url-input').fill(`${serverOrigin}/paywall/paper`)
    await page.getByTestId('web-pdf-open-temp-btn').click()

    await expect(page.getByTestId('web-pdf-modal')).toHaveCount(0, { timeout: 15000 })
    await expectOnlyMainWindow(app)
    await expect(page.getByTestId('temp-doc-banner')).toBeVisible({ timeout: 25000 })
    await expectOnlyMainWindow(app)
    expect(paywallDirectHit403).toBe(true)
    expect(paywallAuthCookieIssued).toBe(true)
    expect(paywallAuthPdfDownloaded).toBe(true)
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 20000
    })
    await page.getByTestId('temp-banner-discard-btn').click()
    await expect(page.getByTestId('temp-doc-banner')).toHaveCount(0, { timeout: 10000 })

    // 3b. 同域再次点「直接入库」：直接静默复用 persist:web-fetch 登录态 Cookie 后台入库进左侧栏，不切走当前阅读页
    const activeTabBeforeCookieReuse = await page.locator('.workspace-tab.is-primary').getAttribute('data-testid')
    await page.getByTestId('open-web-pdf-btn').click()
    await expect(page.getByTestId('web-pdf-modal')).toBeVisible()
    await page.getByTestId('web-pdf-url-input').fill(`${serverOrigin}/paywall/cookie-reuse.pdf`)
    await page.getByTestId('web-pdf-open-library-btn').click()
    await expect(page.getByTestId('web-pdf-modal')).toHaveCount(0, { timeout: 15000 })
    expect(cookieReuseHits).toBe(1)
    await expectOnlyMainWindow(app)
    await expect(page.getByTestId('folder-filter-all')).toContainText('2', { timeout: 10000 })
    expect(await page.locator('.workspace-tab.is-primary').getAttribute('data-testid')).toBe(
      activeTabBeforeCookieReuse
    )

    // 4. 在 AI 对话框中验证窗口伸缩逻辑未变 + 对话内「搜相关文献」AI 推荐与静默核验卡片
    await page.getByTestId('ai-chat-toggle').click()
    const chatWidget = page.getByTestId('ai-chat-widget')
    await expect(chatWidget).toBeVisible()
    await expect(page.getByTestId('ai-skill-starter-grid')).toBeVisible()
    await expect(page.getByTestId('ai-skill-trigger-btn')).toBeVisible()
    await expect(page.getByTestId('ai-sampling-trigger-btn')).toContainText('全篇均衡')

    const beforeResizeBox = (await chatWidget.boundingBox())!
    const leftResizeHandle = page.getByTestId('ai-chat-resize-w')
    const leftHandleBox = (await leftResizeHandle.boundingBox())!
    await page.mouse.move(leftHandleBox.x + leftHandleBox.width / 2, leftHandleBox.y + leftHandleBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(leftHandleBox.x - 120, leftHandleBox.y + leftHandleBox.height / 2, { steps: 6 })
    await page.mouse.up()
    const afterResizeBox = (await chatWidget.boundingBox())!
    expect(afterResizeBox.width).toBeGreaterThan(beforeResizeBox.width + 80)

    await page.getByTestId('ai-chat-close-btn').click()
    await expect(chatWidget).toHaveCount(0)
    await page.getByTestId('ai-chat-toggle').click()
    await expect(chatWidget).toBeVisible()
    const reopenedBox = (await chatWidget.boundingBox())!
    expect(Math.abs(reopenedBox.width - afterResizeBox.width)).toBeLessThanOrEqual(4)

    // 从空白态卡片直接触发「搜相关文献」：渲染在聊天消息流内并带真实性核验状态及并排操作按钮
    await page.getByTestId('ai-skill-starter-search-lit-btn').click()
    const relatedCardsWrap = page.getByTestId('ai-chat-related-papers')
    await expect(relatedCardsWrap).toBeVisible({ timeout: 15000 })
    await expect(chatWidget).not.toContainText('正在同步检索 OpenAlex 与 arXiv 学术库')
    await expect(page.getByTestId('ai-related-paper-card')).toHaveCount(3)
    await expect(page.getByTestId('ai-related-paper-status').nth(0)).toContainText('已核验 OA PDF')
    await expect(page.getByTestId('ai-related-paper-status').nth(1)).toContainText('需认证页面')
    await expect(page.getByTestId('ai-related-paper-status').nth(2)).toContainText('未核验链接')

    // 4a. 点击已核验 OA 论文卡片上的「直接入库」：后台静默写入左侧文献库，不切走当前主阅读页
    const activeTabBeforeCardImport = await page.locator('.workspace-tab.is-primary').getAttribute('data-testid')
    const firstCard = page.getByTestId('ai-related-paper-card').nth(0)
    await expect(firstCard.getByTestId('ai-paper-import-btn')).toBeVisible()
    await firstCard.getByTestId('ai-paper-import-btn').click()
    await expect(firstCard).toContainText('已在文献库', { timeout: 15000 })
    await expect(page.getByTestId('folder-filter-all')).toContainText('3', { timeout: 10000 })
    expect(await page.locator('.workspace-tab.is-primary').getAttribute('data-testid')).toBe(
      activeTabBeforeCardImport
    )

    // 4b. 点击付费墙论文卡片上的「直接入库」：不弹窗打断，左侧出现「待验证获取」队列；点「去验证」在主窗口内嵌完成入库并返回原页
    const secondCard = page.getByTestId('ai-related-paper-card').nth(1)
    await secondCard.getByTestId('ai-paper-import-btn').click()
    await expect(page.getByTestId('library-pending-web-imports')).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('library-pending-web-imports')).toContainText('待验证获取')
    await expectOnlyMainWindow(app)
    expect(await page.locator('.workspace-tab.is-primary').getAttribute('data-testid')).toBe(
      activeTabBeforeCardImport
    )

    await page.getByTestId('pending-web-import-verify-btn').first().click()
    await expect(page.getByTestId('library-pending-web-imports')).toHaveCount(0, { timeout: 25000 })
    await expectOnlyMainWindow(app)
    expect(paywallCardAuthDownloaded).toBe(true)
    await expect(page.getByTestId('folder-filter-all')).toContainText('4', { timeout: 10000 })
    await expect(secondCard).toContainText('已在文献库', { timeout: 10000 })
    expect(await page.locator('.workspace-tab.is-primary').getAttribute('data-testid')).toBe(
      activeTabBeforeCardImport
    )

    // 5. 继续验证同一会话内的 FOCUS 深度总结 + 流式 Markdown 表格渲染 + 导出 .md
    await page.getByTestId('ai-skill-trigger-btn').click()
    await expect(page.getByTestId('ai-skill-popover')).toBeVisible()
    await page.getByTestId('ai-skill-summary-btn').click()

    const summaryBubble = page.getByTestId('ai-chat-msg-assistant').last()
    await expect(summaryBubble).toContainText('FOCUS 深度总结', {
      timeout: 15000
    })
    await expect(summaryBubble.locator('table.ai-md-table')).toContainText('0 px')

    const mdPath = join(exportDir, 'focus-summary.md')
    await app.evaluate(({ dialog }, targetPath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath })
    }, mdPath)
    await page.getByTestId('ai-chat-export-md-btn').last().click()
    await expect(page.getByTestId('ai-chat-export-notice')).toContainText('focus-summary.md', { timeout: 10000 })
    const savedMd = await readFile(mdPath, 'utf8')
    expect(savedMd).toContain('FOCUS 深度总结')

    // 6. 测试独立「读取范围」切换 + 「✦ 技能」触发生成 PPT -> 预览微调 -> 导出 .pptx
    await page.getByTestId('ai-sampling-trigger-btn').click()
    await expect(page.getByTestId('ai-sampling-popover')).toBeVisible()
    await page.getByTestId('ai-sampling-option-custom').click()
    await page.getByTestId('ai-skill-page-range-input').fill('1-2')
    await expect(page.getByTestId('ai-sampling-trigger-btn')).toContainText('P.1-2')
    await page.getByTestId('ai-sampling-option-full-balanced').click()
    await expect(page.getByTestId('ai-sampling-trigger-btn')).toContainText('全篇均衡')

    await page.getByTestId('ai-skill-trigger-btn').click()
    await expect(page.getByTestId('ai-skill-popover')).toBeVisible()
    await page.getByTestId('ai-skill-ppt-btn').click()
    await expect(page.getByTestId('ai-chat-ppt-card')).toContainText('共 3 页 16:9 学术幻灯片', {
      timeout: 15000
    })

    await page.getByTestId('ai-chat-preview-pptx-btn').click()
    const previewModal = page.getByTestId('ppt-preview-modal')
    await expect(previewModal).toBeVisible()
    await page.getByTestId('ppt-edit-title-input').fill('微调后双栏汇报标题')

    const pptxPath = join(exportDir, 'group-report.pptx')
    await app.evaluate(({ dialog }, targetPath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath })
    }, pptxPath)
    await page.getByTestId('ppt-preview-export-btn').click()
    await expect(page.getByTestId('ai-chat-export-notice')).toContainText('group-report.pptx', { timeout: 10000 })

    const pptxBytes = await readFile(pptxPath)
    const zipMap = readZipBuffer(pptxBytes)
    expect(zipMap.has('[Content_Types].xml')).toBe(true)
    expect(zipMap.has('ppt/slides/slide1.xml')).toBe(true)
    expect(zipMap.get('ppt/slides/slide1.xml')?.toString('utf8')).toContain('微调后双栏汇报标题')
    expect(zipMap.has('ppt/slides/slide2.xml')).toBe(true)
    expect(zipMap.has('ppt/slides/slide3.xml')).toBe(true)
    expect(zipMap.has('ppt/notesSlides/notesSlide1.xml')).toBe(true)
    expect(skillPrompts.length).toBeGreaterThanOrEqual(3)

    expect(failures).toEqual([])
  } finally {
    if (prevTestLitEnv === undefined) {
      delete process.env.PAPERFLOW_TEST_LITERATURE_BASE
    } else {
      process.env.PAPERFLOW_TEST_LITERATURE_BASE = prevTestLitEnv
    }
    await running.app.close()
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    await rm(exportDir, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('主窗口内嵌网页标签页防遮挡：悬浮 AI 自动停靠、打开应用设置隐藏原生层、关闭标签保留待验证条目', async () => {
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    if (reqUrl.pathname === '/interactive-paywall') {
      const fetchMode = String(req.headers['sec-fetch-mode'] ?? '')
      if (fetchMode !== 'navigate') {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Interactive verification required')
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>Interactive Paywall Portal</title></head>
<body><h1>Please complete verification</h1></body>
</html>`)
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()))
  const addr = server.address() as { port: number }
  const serverOrigin = `http://127.0.0.1:${addr.port}`

  const prevTestLitEnv = process.env.PAPERFLOW_TEST_LITERATURE_BASE
  process.env.PAPERFLOW_TEST_LITERATURE_BASE = serverOrigin

  const dataDir = await createTestData()
  const running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  running.page.on('pageerror', err => failures.push(err.message))

  try {
    const { app, page } = running

    // 打开悬浮态 AI 对话框
    await page.getByTestId('ai-chat-toggle').click()
    const chatWidget = page.getByTestId('ai-chat-widget')
    await expect(chatWidget).toBeVisible()
    await expect(chatWidget).toHaveClass(/ai-chat-widget--floating/)

    // 通过「+ 链接」点「直接入库」提交互动付费墙链接：不弹窗、不切换页面、左侧进入「待验证获取」队列
    await page.getByTestId('open-web-pdf-btn').click()
    await page.getByTestId('web-pdf-url-input').fill(`${serverOrigin}/interactive-paywall`)
    await page.getByTestId('web-pdf-open-library-btn').click()
    await expect(page.getByTestId('web-pdf-modal')).toHaveCount(0, { timeout: 10000 })
    await expect(page.getByTestId('library-pending-web-imports')).toBeVisible({ timeout: 10000 })
    await expectOnlyMainWindow(app)

    // 点击左侧「去验证」：主窗口内嵌打开网页标签页，悬浮 AI 自动停靠右侧防遮挡
    await page.getByTestId('pending-web-import-verify-btn').first().click()
    await expect(page.getByTestId('embedded-web-pane')).toBeVisible({ timeout: 10000 })
    await expect(chatWidget).toHaveClass(/ai-chat-widget--dock-right/)
    const copyLink = page.getByTestId('web-tab-copy-original-btn')
    await copyLink.click()
    await expect(copyLink).toHaveText('已复制')
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${serverOrigin}/interactive-paywall`)
    // Playwright 也会将 WebContentsView 记为页面。直接核对原生窗口和其子视图。
    const getEmbeddedState = () => app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const windows = BrowserWindow.getAllWindows()
      const tabs = windows[0].contentView.children.filter(child => child instanceof WebContentsView)
      return {
        windows: windows.length,
        tabs: tabs.map(tab => ({ url: tab.webContents.getURL(), visible: tab.getVisible() }))
      }
    })
    const embedded = { windows: 1, tabs: [{ url: `${serverOrigin}/interactive-paywall`, visible: true }] }
    await expect.poll(getEmbeddedState).toEqual(embedded)

    // 点开「应用设置」弹窗：内嵌网页区立即进入防遮挡隐藏态；关闭设置弹窗后恢复
    await page.getByRole('button', { name: '应用设置', exact: true }).click()
    await expect(page.getByTestId('embedded-web-pane-obstructed')).toBeVisible({ timeout: 5000 })
    await expect.poll(getEmbeddedState).toEqual({ windows: 1, tabs: [{ ...embedded.tabs[0], visible: false }] })
    await page.getByRole('button', { name: '关闭应用设置', exact: true }).click()
    await expect(page.getByTestId('embedded-web-pane-obstructed')).toHaveCount(0, { timeout: 5000 })
    await expect.poll(getEmbeddedState).toEqual(embedded)

    // 关闭内嵌网页标签：不丢失左侧待验证条目，AI 对话框自动恢复原悬浮状态
    await page.getByTestId('web-tab-close-inline-btn').click()
    await expect(page.getByTestId('embedded-web-pane')).toHaveCount(0, { timeout: 5000 })
    await expect.poll(getEmbeddedState).toEqual({ windows: 1, tabs: [] })
    await expect(page.getByTestId('library-pending-web-imports')).toContainText('待验证获取')
    await expect(chatWidget).toHaveClass(/ai-chat-widget--floating/)
    expect(failures).toEqual([])
  } finally {
    if (prevTestLitEnv === undefined) {
      delete process.env.PAPERFLOW_TEST_LITERATURE_BASE
    } else {
      process.env.PAPERFLOW_TEST_LITERATURE_BASE = prevTestLitEnv
    }
    await running.app.close()
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    await rm(dataDir, { recursive: true, force: true })
  }
})
