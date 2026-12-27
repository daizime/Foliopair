import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { createTestData, importFixture, launchApp } from './helpers'
import layoutManifest from '../fixtures/verification/layout-analysis/manifest.json'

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

async function zoomUntilMinPercent(page: Page, minPercent = 200): Promise<void> {
  const zoomIn = page.getByRole('button', { name: '放大', exact: true })
  const zoomOutput = page.getByTestId('zoom-level')
  for (let i = 0; i < 16; i += 1) {
    const raw = await zoomOutput.innerText()
    if (Number.parseInt(raw, 10) >= minPercent) break
    await zoomIn.click()
  }
}

async function centerDeltaY(scrollEl: Locator, targetEl: Locator): Promise<number> {
  const [rootBox, targetBox] = await Promise.all([scrollEl.boundingBox(), targetEl.boundingBox()])
  if (!rootBox || !targetBox) return Number.POSITIVE_INFINITY
  const rootMidY = rootBox.y + rootBox.height / 2
  const targetMidY = targetBox.y + targetBox.height / 2
  return Math.abs(targetMidY - rootMidY)
}

async function waitForCenterDeltaBelow(scrollEl: Locator, targetEl: Locator, maxDeltaPx = 24): Promise<void> {
  await expect.poll(async () => centerDeltaY(scrollEl, targetEl), { timeout: 6000 }).toBeLessThanOrEqual(maxDeltaPx)
}

/** 将目标句放进滚动画面的靠下区域（保持可见但明显偏离中心带），便于验证点击/划选自动居中。 */
async function positionElementNearBottomOfViewport(scrollEl: Locator, targetEl: Locator): Promise<{ x: number; y: number }> {
  await targetEl.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'auto' }))
  const scrollBefore = await scrollEl.evaluate(el => el.scrollTop)
  const [rootBox, targetBox] = await Promise.all([scrollEl.boundingBox(), targetEl.boundingBox()])
  if (!rootBox || !targetBox) throw new Error('missing container or target box')
  const desiredScreenY = rootBox.y + rootBox.height * 0.84
  const shiftDown = targetBox.y + targetBox.height / 2 - desiredScreenY
  const nextScroll = Math.max(0, scrollBefore + shiftDown)
  await scrollEl.evaluate((el, y) => {
    el.scrollTo({ top: y, behavior: 'auto' })
  }, nextScroll)
  const movedBox = await targetEl.boundingBox()
  if (!movedBox) throw new Error('target disappeared after positioning')
  return { x: movedBox.x + movedBox.width / 2, y: movedBox.y + movedBox.height / 2 }
}

test('F01 + F02: 全模式悬停整句高亮、点击轮廓框选、双栏锁定/解锁居中与划选中间带规则', async () => {
  const { app, page } = await launchApp(await createTestData(), { deviceScaleFactor: 1 })
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))

  try {
    await importFixture(app, page, 'verification/layout-analysis/' + layoutManifest.file.name)
    await zoomUntilMinPercent(page, 200)
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })

    const pdfScroll = page.locator('.pdf-scroll')
    const transScroll = page.locator('.translation-scroll')
    const modeGroup = page.getByRole('group', { name: '视图模式', exact: true })

    // 1. 单栏原文模式：悬浮出现 .pdf-sentence-hover 且无框选；点击出现框选并居中
    const page2Container = page.locator('.pdf-page[data-page-number="2"]')
    await expect(page2Container).toHaveCount(1)
    await page2Container.scrollIntoViewIfNeeded()
    await expect(page2Container).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    const page2LowerSpan = page2Container
      .locator('.textLayer span')
      .filter({ hasText: 'Left lower band resumes' })
      .first()
    await expect(page2LowerSpan).toBeVisible({ timeout: 10000 })

    await positionElementNearBottomOfViewport(pdfScroll, page2LowerSpan)
    // 等真实文字层位置稳定再移动鼠标，避免使用缩放或重排前的屏幕坐标。
    await page2LowerSpan.hover()
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-highlight-layer .pdf-sentence-hover')).toHaveCount(1)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-highlight-layer .pdf-sentence-highlight')).toHaveCount(0)

    await page2LowerSpan.click()
    const activeLeftPath = page.locator('.pdf-page[data-page-number="2"] .pdf-highlight-layer .pdf-sentence-highlight').first()
    await expect(activeLeftPath).toBeVisible()
    await waitForCenterDeltaBelow(pdfScroll, activeLeftPath)

    // 点击已居中框选句的新坐标以取消框选，再测单栏译文
    const recenteredBox = (await activeLeftPath.boundingBox())!
    await page.mouse.click(recenteredBox.x + recenteredBox.width / 2, recenteredBox.y + recenteredBox.height / 2)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-highlight-layer .pdf-sentence-highlight')).toHaveCount(0)

    // 2. 切回双栏锁定模式（同时会渲染译文面板及第 2 页热区）
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 2)

    // 2a. 先测试单栏译文模式：悬浮出现 .is-hovered 且无多边形框选；点击出现框选并居中
    await modeGroup.getByRole('button', { name: '译文', exact: true }).click()
    const transPage2 = page.locator('.translation-page[data-page-number="2"]')
    await transPage2.scrollIntoViewIfNeeded()
    await expect(transPage2).toHaveAttribute('data-analyzed', 'true', { timeout: 15000 })
    await expect(transPage2.locator('.translation-mirror-sentence').first()).toBeVisible({
      timeout: 15000
    })
    const transMirrorLower = transPage2.locator('.translation-mirror-sentence').last()
    const transPt = await positionElementNearBottomOfViewport(transScroll, transMirrorLower)
    await page.mouse.move(transPt.x, transPt.y)
    await expect(page.locator('.translation-page[data-page-number="2"] .translation-mirror-sentence.is-hovered')).toHaveCount(1)
    await expect(page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon')).toHaveCount(0)

    await page.mouse.click(transPt.x, transPt.y)
    const activeTransPoly = page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon').first()
    await expect(activeTransPoly).toBeVisible()
    await waitForCenterDeltaBelow(transScroll, activeTransPoly)

    // 3. 双栏锁定模式：双向悬停、双向点击同步居中、已框选与另一句悬停互不干扰
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 2)

    const lockBtn = page.getByRole('button', { name: '滚动同步锁定', exact: true })
    await expect(lockBtn).toHaveAttribute('aria-pressed', 'true')

    // 点掉此前选中
    await page.mouse.click(
      (await page.locator('.pdf-page[data-page-number="2"]').boundingBox())!.x + 4,
      (await page.locator('.pdf-page[data-page-number="2"]').boundingBox())!.y + 4
    )
    await expect(page.locator('.pdf-sentence-highlight')).toHaveCount(0)
    await expect(page.locator('.translation-sentence-polygon')).toHaveCount(0)

    // 悬浮左栏第 2 页上段句 -> 左右双侧同步悬停高亮且无框选
    const p2UpperSpan = page
      .locator('.pdf-page[data-page-number="2"] .textLayer span')
      .filter({ hasText: 'Left upper band stays' })
      .first()
    const upperClickPt = await positionElementNearBottomOfViewport(pdfScroll, p2UpperSpan)
    await page.mouse.move(upperClickPt.x, upperClickPt.y)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-hover')).toHaveCount(1)
    await expect(page.locator('.translation-page[data-page-number="2"] .translation-mirror-sentence.is-hovered')).toHaveCount(1)
    await expect(page.locator('.pdf-sentence-highlight')).toHaveCount(0)

    // 点击左栏该句 -> 左右两侧都进入框选且两侧同时居中到各自视口中心
    await page.mouse.click(upperClickPt.x, upperClickPt.y)
    const leftPolyUpper = page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight').first()
    const rightPolyUpper = page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon').first()
    await expect(leftPolyUpper).toBeVisible()
    await expect(rightPolyUpper).toBeVisible()
    await waitForCenterDeltaBelow(pdfScroll, leftPolyUpper)
    await waitForCenterDeltaBelow(transScroll, rightPolyUpper)

    // A 句保持框选的同时，鼠标悬浮右栏可视区域内的另一句 B -> A 句框选保留，B 句双侧悬停高亮
    const visibleInactiveRightHoverPt = await page.evaluate(() => {
      const root = document.querySelector('.translation-scroll')
      if (!root) return null
      const rootRect = root.getBoundingClientRect()
      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.translation-page[data-page-number="2"] .translation-mirror-sentence:not(.is-active)'
        )
      )
      for (const candidate of candidates) {
        const box = candidate.getBoundingClientRect()
        if (
          box.width > 4 &&
          box.height > 4 &&
          box.left >= rootRect.left + 4 &&
          box.right <= rootRect.right - 4 &&
          box.top >= rootRect.top + 4 &&
          box.bottom <= rootRect.bottom - 4
        ) {
          const cx = box.left + Math.min(box.width / 2, Math.max(8, rootRect.right - 8 - box.left))
          const cy = box.top + box.height / 2
          const hit = document.elementFromPoint(cx, cy)
          if (hit && (hit === candidate || candidate.contains(hit))) {
            return { x: cx, y: cy }
          }
        }
      }
      return null
    })
    expect(visibleInactiveRightHoverPt).not.toBeNull()
    await page.mouse.move(visibleInactiveRightHoverPt!.x, visibleInactiveRightHoverPt!.y)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight')).toHaveCount(1)
    await expect(page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon')).toHaveCount(1)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-hover')).toHaveCount(1)
    await expect(page.locator('.translation-page[data-page-number="2"] .translation-mirror-sentence.is-hovered')).toHaveCount(1)

    // 3b. 中间带划选规则：目标已在视口中心，拖选文字松手不跳滚；滚动至边缘再拖选松手柔和居中
    const centeredSpan = page
      .locator('.pdf-page[data-page-number="2"] .textLayer span')
      .filter({ hasText: 'Left upper band stays' })
      .first()
    await centeredSpan.evaluate(el => {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'auto' })
    })
    await page.waitForTimeout(120)
    const centerCheckPt = await pdfScroll.evaluate(el => el.scrollTop)
    const midBox = (await centeredSpan.boundingBox())!
    await page.mouse.move(midBox.x + 2, midBox.y + midBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(midBox.x + 56, midBox.y + midBox.height / 2, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(250)
    const afterMidDragScrollTop = await pdfScroll.evaluate(el => el.scrollTop)
    expect(Math.abs(afterMidDragScrollTop - centerCheckPt)).toBeLessThanOrEqual(4)

    // 移至边缘后划选 -> 松手后居中到画面中间
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await positionElementNearBottomOfViewport(pdfScroll, centeredSpan)
    const edgeBox = (await centeredSpan.boundingBox())!
    await page.mouse.move(edgeBox.x + 2, edgeBox.y + edgeBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(edgeBox.x + 56, edgeBox.y + edgeBox.height / 2, { steps: 8 })
    await page.mouse.up()
    await waitForCenterDeltaBelow(pdfScroll, centeredSpan, 30)

    // 4. 双栏未锁定模式：悬浮仍双向高亮；点击各自居中、互不牵引另一侧
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    const clearMarginBox = (await page.locator('.pdf-page[data-page-number="2"]').boundingBox())!
    await page.mouse.click(clearMarginBox.x + 4, clearMarginBox.y + 4)
    await expect(page.locator('.pdf-sentence-highlight')).toHaveCount(0)

    await lockBtn.click()
    await expect(lockBtn).toHaveAttribute('aria-pressed', 'false')

    // 让右侧滑到页面 1 顶部（与左侧第 2 页错开）
    await transScroll.evaluate(el => {
      el.scrollTo({ top: 0, behavior: 'auto' })
    })
    const rightFrozenTop = await transScroll.evaluate(el => el.scrollTop)

    // 点击左侧第 2 页偏下句子 -> 仅左侧居中，右侧 scrollTop 保持独立不动；右侧切到第 2 页时同样保留框选态
    const leftClickPtUnlocked = await positionElementNearBottomOfViewport(pdfScroll, p2UpperSpan)
    await page.mouse.click(leftClickPtUnlocked.x, leftClickPtUnlocked.y)
    await expect(leftPolyUpper).toBeVisible()
    await waitForCenterDeltaBelow(pdfScroll, leftPolyUpper)
    await page.waitForTimeout(250)
    expect(Math.abs((await transScroll.evaluate(el => el.scrollTop)) - rightFrozenTop)).toBeLessThanOrEqual(2)

    await transPage2.scrollIntoViewIfNeeded()
    await expect(transPage2).toHaveAttribute('data-analyzed', 'true', { timeout: 15000 })
    await expect(rightPolyUpper).toBeVisible()

    // 固定左侧滚动，点击右侧第 1 页偏下热区 -> 仅右侧居中，左侧 scrollTop 不变
    const leftFrozenTop = await pdfScroll.evaluate(el => el.scrollTop)
    const p1RightHotspot = page.locator('.translation-page[data-page-number="1"] .translation-mirror-sentence').last()
    const rightClickPtUnlocked = await positionElementNearBottomOfViewport(transScroll, p1RightHotspot)
    await page.mouse.move(rightClickPtUnlocked.x, rightClickPtUnlocked.y)
    await expect(page.locator('.pdf-page[data-page-number="1"] .pdf-sentence-hover')).toHaveCount(1)
    await page.mouse.click(rightClickPtUnlocked.x, rightClickPtUnlocked.y)
    await waitForCenterDeltaBelow(transScroll, page.locator('.translation-page[data-page-number="1"] .translation-sentence-polygon').first())
    await page.waitForTimeout(250)
    expect(Math.abs((await pdfScroll.evaluate(el => el.scrollTop)) - leftFrozenTop)).toBeLessThanOrEqual(2)

    expect(failures).toEqual([])
  } finally {
    await app.close()
  }
})

async function makeSyntheticSingleColumnPaper(filePath: string): Promise<void> {
  // 合成素材：单栏排版宽行文本 PDF，第 1 页底部放目标句并附第 2 页提供纵向滚动余量，避免 scrollTop=0 夹紧导致无法居中
  const doc = await PDFDocument.create()
  doc.setTitle('Synthetic Single Column Comfort Zoom')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page1 = doc.addPage([612, 792])
  page1.drawText('Single-Column Section Heading', { x: 72, y: 720, size: 14, font })
  page1.drawText(
    'This full-width single-column sentence verifies comfortable margin-trimming zoom cleanly.',
    { x: 72, y: 120, size: 11, font }
  )
  const page2 = doc.addPage([612, 792])
  page2.drawText('Continuation paragraph on page two providing vertical scroll headroom.', {
    x: 72,
    y: 720,
    size: 11,
    font
  })
  await writeFile(filePath, new Uint8Array(await doc.save()))
}

test('点击居中在所有阅读模式下自动适度放大并聚焦当前阅读栏（双栏排挤邻栏、单栏去白边且受字号舒适上限约束）', async () => {
  const dataDir = await createTestData()
  const pdfDir = await mkdtemp(join(tmpdir(), 'foliopair-focus-zoom-'))
  const singleColPdfPath = join(pdfDir, 'Synthetic-Single-Col-Focus.pdf')
  await makeSyntheticSingleColumnPaper(singleColPdfPath)

  const { app, page } = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))

  try {
    await importFixture(app, page, 'verification/layout-analysis/' + layoutManifest.file.name)
    const modeGroup = page.getByRole('group', { name: '视图模式', exact: true })
    const zoomOutput = page.getByTestId('zoom-level')
    const pdfScroll = page.locator('.pdf-scroll')
    const transScroll = page.locator('.translation-scroll')

    // 1. 双栏模式默认适合宽度下：点击第 2 页原文左排句子 -> 自动放大、垂直居中并水平居中左排（右排被挤出视口）
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 2)
    const initialDualZoom = Number.parseInt(await zoomOutput.innerText(), 10)
    expect(initialDualZoom).toBeLessThan(120)

    const p2LeftSpan = page
      .locator('.pdf-page[data-page-number="2"] .textLayer span')
      .filter({ hasText: 'Left upper band stays' })
      .first()
    const p2RightSpan = page
      .locator('.pdf-page[data-page-number="2"] .textLayer span')
      .filter({ hasText: 'Right upper band follows' })
      .first()
    await p2LeftSpan.scrollIntoViewIfNeeded()
    await expect(p2LeftSpan).toBeVisible({ timeout: 10000 })
    const leftPt = (await p2LeftSpan.boundingBox())!
    await page.mouse.click(leftPt.x + leftPt.width / 2, leftPt.y + leftPt.height / 2)

    await expect
      .poll(async () => Number.parseInt(await zoomOutput.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(initialDualZoom + 20)
    const afterDualLeftClickZoom = Number.parseInt(await zoomOutput.innerText(), 10)
    expect(afterDualLeftClickZoom).toBeLessThanOrEqual(210)

    const p2LeftHighlight = page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight').first()
    await expect(p2LeftHighlight).toBeVisible()
    await waitForCenterDeltaBelow(pdfScroll, p2LeftHighlight, 30)

    await expect
      .poll(
        async () => {
          const [rootBox, lBox, rBox] = await Promise.all([
            pdfScroll.boundingBox(),
            p2LeftHighlight.boundingBox(),
            p2RightSpan.boundingBox()
          ])
          if (!rootBox || !lBox || !rBox) return false
          const leftFits = lBox.x >= rootBox.x - 4 && lBox.x + lBox.width <= rootBox.x + rootBox.width + 4
          const rightPushedOut = rBox.x >= rootBox.x + rootBox.width - 6
          return leftFits && rightPushedOut
        },
        { timeout: 6000 }
      )
      .toBe(true)

    // 2. 点击译文右排（Right lower band）-> 平滑横向平移并将右排居中到视口中心，原文左排被挤出视口左侧
    const transMirrorItems = page.locator('.translation-page[data-page-number="2"] .translation-mirror-sentence')
    await expect(transMirrorItems.first()).toBeVisible({ timeout: 10000 })
    const transRightMirror = transMirrorItems.last()
    await transRightMirror.scrollIntoViewIfNeeded()
    await transRightMirror.click()

    await waitForCenterDeltaBelow(transScroll, page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon').first(), 30)
    await expect
      .poll(
        async () => {
          const [rootBox, leftMirrorBox, rightPolyBox] = await Promise.all([
            transScroll.boundingBox(),
            transMirrorItems.nth(1).boundingBox(),
            page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon').first().boundingBox()
          ])
          if (!rootBox || !leftMirrorBox || !rightPolyBox) return false
          const rightFits =
            rightPolyBox.x >= rootBox.x - 4 && rightPolyBox.x + rightPolyBox.width <= rootBox.x + rootBox.width + 4
          const leftPushedOut = leftMirrorBox.x + leftMirrorBox.width <= rootBox.x + 6
          return rightFits && leftPushedOut
        },
        { timeout: 6000 }
      )
      .toBe(true)

    // 3. 原文单栏模式下：先缩回 100% 浏览态，再点击左排 -> 自动适度放大并受舒适字号上限约束 (<= 210%，不会盲目放大到 350%+)
    await modeGroup.getByRole('button', { name: '原文', exact: true }).click()
    const zoomOutBtn = page.getByRole('button', { name: '缩小', exact: true })
    for (let i = 0; i < 16; i += 1) {
      if (Number.parseInt(await zoomOutput.innerText(), 10) <= 105) break
      await zoomOutBtn.click()
    }
    const sourceInitialZoom = Number.parseInt(await zoomOutput.innerText(), 10)
    expect(sourceInitialZoom).toBeLessThanOrEqual(105)
    await p2LeftSpan.scrollIntoViewIfNeeded()
    const sourcePt = (await p2LeftSpan.boundingBox())!
    await page.mouse.click(sourcePt.x + sourcePt.width / 2, sourcePt.y + sourcePt.height / 2)
    await expect
      .poll(async () => Number.parseInt(await zoomOutput.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(sourceInitialZoom + 50)
    expect(Number.parseInt(await zoomOutput.innerText(), 10)).toBeLessThanOrEqual(210)
    await waitForCenterDeltaBelow(pdfScroll, page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight').first(), 30)

    // 4. 译文单栏模式下：缩回 100% 并取消此前框选后点击第 2 页译文热区 -> 自动放大且垂直居中
    await modeGroup.getByRole('button', { name: '译文', exact: true }).click()
    for (let i = 0; i < 16; i += 1) {
      if (Number.parseInt(await zoomOutput.innerText(), 10) <= 105) break
      await zoomOutBtn.click()
    }
    const transInitialZoom = Number.parseInt(await zoomOutput.innerText(), 10)
    await page.locator('.translation-page[data-page-number="2"]').click({ position: { x: 4, y: 4 } })
    await expect(page.locator('.translation-sentence-polygon')).toHaveCount(0)
    const transPage2Mirror = page.locator('.translation-page[data-page-number="2"] .translation-mirror-sentence').nth(1)
    await transPage2Mirror.scrollIntoViewIfNeeded()
    await transPage2Mirror.click()
    await expect
      .poll(async () => Number.parseInt(await zoomOutput.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(transInitialZoom + 15)
    expect(Number.parseInt(await zoomOutput.innerText(), 10)).toBeLessThanOrEqual(210)
    const transPoly = page.locator('.translation-page[data-page-number="2"] .translation-sentence-polygon').first()
    await expect(transPoly).toBeVisible({ timeout: 8000 })
    await waitForCenterDeltaBelow(transScroll, transPoly, 30)
    // 完成动画后再验一次，避免高亮仅在过渡中途经过中心线。
    await expect(transScroll).not.toHaveAttribute('data-focus-zoom-animating', 'true')
    await waitForCenterDeltaBelow(transScroll, transPoly, 30)
    await expect.poll(() => transPoly.evaluate(path => {
      const active = path.closest('.translation-page')?.querySelector('.translation-mirror-sentence.is-active')
      if (!active) return Number.POSITIVE_INFINITY
      const a = path.getBoundingClientRect()
      const b = active.getBoundingClientRect()
      return Math.abs((a.top + a.bottom - b.top - b.bottom) / 2)
    })).toBeLessThanOrEqual(2)

    // 5. 导入单栏 PDF（合成素材）验证双栏模式下点击全宽句子：适度裁边放大且保持整句不左右溢出
    await app.evaluate(({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
    }, [singleColPdfPath])
    await page.getByRole('button', { name: '导入 PDF', exact: true }).click()
    const singleSpan = page
      .locator('.pdf-page[data-page-number="1"] .textLayer span')
      .filter({ hasText: 'This full-width single-column sentence' })
      .first()
    await expect(singleSpan).toBeVisible({ timeout: 30000 })
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 1)
    await expect
      .poll(async () => Number.parseInt(await zoomOutput.innerText(), 10), { timeout: 8000 })
      .toBeLessThanOrEqual(115)
    const singleInitialZoom = Number.parseInt(await zoomOutput.innerText(), 10)
    await singleSpan.scrollIntoViewIfNeeded()
    await expect(singleSpan).toBeVisible({ timeout: 10000 })
    const singlePt = (await singleSpan.boundingBox())!
    await page.mouse.click(singlePt.x + singlePt.width / 2, singlePt.y + singlePt.height / 2)

    await expect
      .poll(async () => Number.parseInt(await zoomOutput.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(singleInitialZoom + 5)
    const singleHighlight = page.locator('.pdf-page[data-page-number="1"] .pdf-sentence-highlight').first()
    await expect(singleHighlight).toBeVisible()
    await waitForCenterDeltaBelow(pdfScroll, singleHighlight, 30)
    const [rootBox, hiBox] = await Promise.all([pdfScroll.boundingBox(), singleHighlight.boundingBox()])
    expect(rootBox).not.toBeNull()
    expect(hiBox).not.toBeNull()
    expect(hiBox!.x).toBeGreaterThanOrEqual(rootBox!.x - 2)
    expect(hiBox!.x + hiBox!.width).toBeLessThanOrEqual(rootBox!.x + rootBox!.width + 2)

    expect(failures).toEqual([])
  } finally {
    await app.close()
    await rm(pdfDir, { recursive: true, force: true })
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('译文模式开启文内搜索或打开扫描页时顶部不出现白条，双栏模式保留对齐占位', async () => {
  const dataDir = await createTestData()
  const { app, page } = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))

  try {
    await importFixture(app, page, 'verification/layout-analysis/' + layoutManifest.file.name)
    const modeGroup = page.getByRole('group', { name: '视图模式', exact: true })
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 1)

    // 打开文内搜索条：双栏模式下两侧滚动区顶部保持对齐
    await page.getByRole('button', { name: '文内搜索', exact: true }).click()
    await page.locator('.reader-search-bar input').fill('Left')
    const dualSpacer = page.locator('.translation-header-spacer')
    await expect(dualSpacer).toHaveCount(1)
    const [dualPdfBox, dualTransBox, spacerBox] = await Promise.all([
      page.locator('.pdf-scroll').boundingBox(),
      page.locator('.translation-scroll').boundingBox(),
      dualSpacer.boundingBox()
    ])
    expect(spacerBox!.height).toBeGreaterThan(20)
    expect(Math.abs(dualPdfBox!.y - dualTransBox!.y)).toBeLessThanOrEqual(2)

    // 切到纯译文模式（搜索条仍挂载于隐藏的原文栏）：顶部白条占位必须完全消失，滚动区紧贴面板顶边
    await modeGroup.getByRole('button', { name: '译文', exact: true }).click()
    await expect(page.locator('.translation-header-spacer')).toHaveCount(0)
    const [transPanelBox, transScrollBox] = await Promise.all([
      page.locator('.translation-panel').boundingBox(),
      page.locator('.translation-scroll').boundingBox()
    ])
    expect(Math.abs(transScrollBox!.y - transPanelBox!.y)).toBeLessThanOrEqual(1)

    // 在纯译文模式按快捷键，应回到双栏并聚焦可见的搜索框。
    await page.keyboard.press('Control+f')
    await expect(modeGroup.getByRole('button', { name: '双栏', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.reader-search-bar input')).toBeFocused()
    await expect(page.locator('.reader-search-bar__status')).toContainText(/第 \d+ 页/)
    await expect(dualSpacer).toHaveCount(1)
    const dualSpacerBack = await dualSpacer.boundingBox()
    expect(dualSpacerBack!.height).toBeGreaterThan(20)

    // 导入扫描页 PDF（左侧显示无字警告 .reader-notice）切到译文模式：同样不出现顶部白条
    await importFixture(app, page, 'scanned.pdf')
    await expect(page.locator('.pdf-page[data-page-number="1"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    await expect(page.locator('.reader-notice').filter({ hasText: '暂不支持 OCR' })).toBeVisible()
    await modeGroup.getByRole('button', { name: '译文', exact: true }).click()
    await page.waitForTimeout(150)
    await expect(page.locator('.translation-header-spacer')).toHaveCount(0)
    const [scanPanelBox, scanScrollBox] = await Promise.all([
      page.locator('.translation-panel').boundingBox(),
      page.locator('.translation-scroll').boundingBox()
    ])
    expect(Math.abs(scanScrollBox!.y - scanPanelBox!.y)).toBeLessThanOrEqual(1)

    expect(failures).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('手动缩放与点击自动缩放居中全程双缓冲保持画布可见不闪白屏且释出旧缓存', async () => {
  const dataDir = await createTestData()
  const { app, page } = await launchApp(dataDir, { deviceScaleFactor: 1 })
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))

  const startProbe = async (pageNum: number): Promise<void> => {
    await page.evaluate(targetPageNum => {
      const w = window as unknown as {
        __zoomFlashProbe?: {
          running: boolean
          frames: Array<{
            rendered: string | undefined
            hasVisibleCanvas: boolean
            hasStatusOverlay: boolean
            canvasCount: number
          }>
        }
      }
      const frames: Array<{
        rendered: string | undefined
        hasVisibleCanvas: boolean
        hasStatusOverlay: boolean
        canvasCount: number
      }> = []
      const state = { running: true, frames }
      w.__zoomFlashProbe = state
      const sample = (): void => {
        const pageEl = document.querySelector<HTMLElement>(`.pdf-page[data-page-number="${targetPageNum}"]`)
        if (pageEl) {
          const surfaces = Array.from(pageEl.querySelectorAll<HTMLElement>('.pdf-page-mount .pdf-page-surface'))
          const canvases = Array.from(pageEl.querySelectorAll<HTMLCanvasElement>('.pdf-page-mount canvas'))
          const hasVisibleCanvas = surfaces.some(surface => {
            if (getComputedStyle(surface).opacity === '0') return false
            const c = surface.querySelector('canvas')
            if (!c) return false
            const rect = c.getBoundingClientRect()
            return c.width > 0 && c.height > 0 && rect.width > 10 && rect.height > 10
          })
          frames.push({
            rendered: pageEl.dataset.rendered,
            hasVisibleCanvas,
            hasStatusOverlay: Boolean(pageEl.querySelector('.pdf-page-status')),
            canvasCount: canvases.length
          })
        }
        if (state.running) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, pageNum)
  }

  const stopAndCollectProbe = async (): Promise<
    Array<{ rendered: string | undefined; hasVisibleCanvas: boolean; hasStatusOverlay: boolean; canvasCount: number }>
  > =>
    page.evaluate(() => {
      const w = window as unknown as {
        __zoomFlashProbe?: {
          running: boolean
          frames: Array<{
            rendered: string | undefined
            hasVisibleCanvas: boolean
            hasStatusOverlay: boolean
            canvasCount: number
          }>
        }
      }
      if (!w.__zoomFlashProbe) return []
      w.__zoomFlashProbe.running = false
      return w.__zoomFlashProbe.frames
    })

  try {
    await importFixture(app, page, 'verification/layout-analysis/' + layoutManifest.file.name)
    const modeGroup = page.getByRole('group', { name: '视图模式', exact: true })
    await modeGroup.getByRole('button', { name: '双栏', exact: true }).click()
    await waitForPageReady(page, 2)

    // 1. 手动点击两次放大，采样全过程绝不允许画布消失或闪出“正在渲染”遮罩
    const p2LeftSpan = page
      .locator('.pdf-page[data-page-number="2"] .textLayer span')
      .filter({ hasText: 'Left upper band stays' })
      .first()
    await p2LeftSpan.scrollIntoViewIfNeeded()
    await expect(page.locator('.pdf-page[data-page-number="2"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })

    await startProbe(2)
    await page.getByRole('button', { name: '放大', exact: true }).click()
    await page.getByRole('button', { name: '放大', exact: true }).click()
    await expect(page.locator('.pdf-page[data-page-number="2"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    const manualFrames = await stopAndCollectProbe()
    expect(manualFrames.length).toBeGreaterThan(0)
    expect(manualFrames.every(f => f.hasVisibleCanvas && !f.hasStatusOverlay)).toBe(true)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-page-mount canvas')).toHaveCount(1)

    // 2. 退回双栏全览小倍率后，点击左栏句子触发 FLIP 缩放+居中：全程同样无白屏且终态收束为 1 个 canvas
    const zoomOutBtn = page.getByRole('button', { name: '缩小', exact: true })
    const zoomOutput = page.getByTestId('zoom-level')
    for (let i = 0; i < 10; i += 1) {
      if (Number.parseInt(await zoomOutput.innerText(), 10) <= 95) break
      await zoomOutBtn.click()
    }
    await expect(page.locator('.pdf-page[data-page-number="2"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    await p2LeftSpan.scrollIntoViewIfNeeded()
    await expect(p2LeftSpan).toBeVisible({ timeout: 10000 })
    const pt = (await p2LeftSpan.boundingBox())!

    await startProbe(2)
    await page.mouse.click(pt.x + pt.width / 2, pt.y + pt.height / 2)
    await expect
      .poll(async () => Number.parseInt(await zoomOutput.innerText(), 10), { timeout: 8000 })
      .toBeGreaterThan(140)
    await expect(page.locator('.pdf-page[data-page-number="2"]')).toHaveAttribute('data-rendered', 'true', {
      timeout: 30000
    })
    await waitForCenterDeltaBelow(
      page.locator('.pdf-scroll'),
      page.locator('.pdf-page[data-page-number="2"] .pdf-sentence-highlight').first(),
      30
    )
    const flipFrames = await stopAndCollectProbe()
    expect(flipFrames.length).toBeGreaterThan(0)
    expect(flipFrames.every(f => f.hasVisibleCanvas && !f.hasStatusOverlay)).toBe(true)
    await expect(page.locator('.pdf-page[data-page-number="2"] .pdf-page-mount canvas')).toHaveCount(1)

    expect(failures).toEqual([])
  } finally {
    await app.close()
    await rm(dataDir, { recursive: true, force: true })
  }
})
