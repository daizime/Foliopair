import { expect, test } from '@playwright/test'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createTestData, importFixture, launchApp } from './helpers'

test('数据存储设置迁移合成 PDF 后重新打开文献并保留快捷键和阅读主题', async () => {
  test.skip(Boolean(process.env.PAPERFLOW_EXECUTABLE), '使用源码入口指定独立配置根，保护实机默认文献库。')
  const root = await createTestData()
  const source = join(root, 'Foliopair')
  const target = join(root, '新文献目录')
  const relaunchReceipt = join(root, 'relaunch-request.txt')
  await mkdir(target)
  const first = await launchApp(source, { storageHome: root })
  let selectedFilename: string
  try {
    await importFixture(first.app, first.page, 'verification/layout-analysis/two-column-academic-fixture.pdf')
    await expect(first.page.locator('.pdf-page[data-page-number="1"] canvas').first()).toBeVisible()
    selectedFilename = await first.page.evaluate(async () => (await window.paperflow.listDocuments())[0].originalFilename)
    await first.page.getByRole('button', { name: '应用设置', exact: true }).click()
    const settings = first.page.getByRole('dialog', { name: '应用设置' })
    await settings.getByRole('button', { name: '快捷键', exact: true }).click()
    await settings.getByTestId('shortcut-bind-toggleTheme').click()
    await first.page.keyboard.press('g')
    await expect(settings.getByTestId('shortcut-bind-toggleTheme')).toContainText('G')
    await settings.getByRole('button', { name: '关闭应用设置' }).click()
    await first.page.keyboard.press('g')
    await expect(first.page.locator('html')).toHaveAttribute('data-theme', 'sepia')

    // 原生选择器模拟返回目标。重启调用记录后由 Playwright 重新连接，底层迁移和 Electron 流程真实运行。
    await first.app.evaluate(({ app, dialog }, { target, receipt }) => {
      const files = process.getBuiltinModule('node:fs')
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
      app.relaunch = () => { files?.writeFileSync(receipt, 'relaunch') }
    }, { target, receipt: relaunchReceipt })
    await first.page.getByRole('button', { name: '应用设置', exact: true }).click()
    await expect(settings.getByText(source, { exact: true })).toBeVisible()
    const closed = first.app.waitForEvent('close')
    await settings.getByRole('button', { name: '选择新目录并迁移…', exact: true }).click()
    await closed
    expect(await readFile(relaunchReceipt, 'utf8')).toBe('relaunch')
    // 此时旧进程已退出，启动验证前原库仍完整。
    expect((await stat(join(source, 'foliopair.sqlite'))).isFile()).toBe(true)
  } finally {
    await first.app.close().catch(() => {})
  }

  const restarted = await launchApp(target, { storageHome: root })
  try {
    const sidebar = restarted.page.getByRole('complementary', { name: '文献库' })
    await expect(sidebar.getByRole('button', { name: selectedFilename, exact: true })).toBeVisible()
    await expect(restarted.page.locator('.pdf-page[data-page-number="1"] canvas').first()).toBeVisible()
    await expect(restarted.page.locator('html')).toHaveAttribute('data-theme', 'sepia')
    await expect.poll(() => stat(join(source, 'foliopair.sqlite')).then(() => false, () => true)).toBe(true)
    expect((await stat(join(target, 'foliopair.sqlite'))).isFile()).toBe(true)
    await restarted.page.getByRole('button', { name: '应用设置', exact: true }).click()
    const settings = restarted.page.getByRole('dialog', { name: '应用设置' })
    await expect(settings.getByText(target, { exact: true })).toBeVisible()
    await settings.getByRole('button', { name: '快捷键', exact: true }).click()
    await expect(settings.getByTestId('shortcut-bind-toggleTheme')).toContainText('G')
    await settings.getByRole('button', { name: '软件更新', exact: true }).click()
    await expect(settings.getByRole('button', { name: '检查更新', exact: true })).toBeEnabled()
    await expect(settings.getByText('当前运行方式使用独立的更新渠道。')).toBeVisible()
  } finally {
    await restarted.app.close()
  }
})

test('应用设置与翻译设置切换分类/引擎时弹窗尺寸与位置保持恒定，不突然变大或拉长', async () => {
  const dataDir = await createTestData()
  const running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  try {
    const { page } = running

    await page.getByRole('button', { name: '应用设置', exact: true }).click()
    const appDialog = page.getByRole('dialog', { name: '应用设置', exact: true })
    await expect(appDialog).toBeVisible()

    const baselineBox = (await appDialog.boundingBox())!
    expect(baselineBox.height).toBeLessThanOrEqual(602)

    for (const tabLabel of ['网页与临时阅览', '划词翻译', '快捷键', '软件更新', '数据存储']) {
      await appDialog.getByRole('button', { name: tabLabel, exact: true }).click()
      const currentBox = (await appDialog.boundingBox())!
      expect(Math.abs(currentBox.width - baselineBox.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(currentBox.height - baselineBox.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(currentBox.x - baselineBox.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(currentBox.y - baselineBox.y)).toBeLessThanOrEqual(1)
    }

    // 切回快捷键页，确认长列表在固定高度内滚动且底部栏位于弹窗可视范围内
    await appDialog.getByRole('button', { name: '快捷键', exact: true }).click()
    const shortcutMetrics = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('.app-settings.translation-modal')!
      const body = dialog.querySelector<HTMLElement>('.study-shortcuts-body')!
      const footer = dialog.querySelector<HTMLElement>('.translation-modal__footer')!
      const dialogRect = dialog.getBoundingClientRect()
      const footerRect = footer.getBoundingClientRect()
      return {
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        footerInsideDialog: footerRect.bottom <= dialogRect.bottom + 1
      }
    })
    expect(shortcutMetrics.scrollHeight).toBeGreaterThan(shortcutMetrics.clientHeight)
    expect(shortcutMetrics.footerInsideDialog).toBe(true)
    await appDialog.getByRole('button', { name: '关闭应用设置', exact: true }).click()
    await expect(appDialog).toHaveCount(0)

    // 验证翻译与 AI 引擎设置切换不同引擎卡片时窗口尺寸恒定
    await page.getByRole('button', { name: '翻译设置', exact: true }).click()
    const transDialog = page.getByRole('dialog', { name: '翻译与 AI 引擎设置', exact: true })
    await expect(transDialog).toBeVisible()
    await expect(transDialog.getByTestId('engine-deck-trigger')).toBeVisible()
    const transBaseBox = (await transDialog.boundingBox())!

    for (const cardId of ['cli-codex', 'api-ollama', 'cli-custom', 'api-deepseek']) {
      await transDialog.getByTestId('engine-deck-trigger').click()
      const option = transDialog.getByTestId(`engine-picker-card-${cardId}`)
      await option.scrollIntoViewIfNeeded()
      await option.click()
      const nextBox = (await transDialog.boundingBox())!
      expect(Math.abs(nextBox.width - transBaseBox.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(nextBox.height - transBaseBox.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(nextBox.x - transBaseBox.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(nextBox.y - transBaseBox.y)).toBeLessThanOrEqual(1)
    }

    await transDialog.getByRole('button', { name: '关闭设置', exact: true }).click()
    await expect(transDialog).toHaveCount(0)
  } finally {
    await running.app.close()
  }
})

test('左侧栏独立底脚栏承载应用设置与按需更新胶囊，导入提示胶囊停靠分类文献栏底部不遮挡当前查看', async () => {
  const dataDir = await createTestData()
  const running = await launchApp(dataDir, { deviceScaleFactor: 1 })
  try {
    const { app, page } = running

    // 1. 顶栏右侧不再放应用设置，顺序为 翻译设置 -> AI 对话 -> 阅读主题
    const headerRightOrder = await page.evaluate(() => {
      const right = document.querySelector<HTMLElement>('.app-header__right')
      if (!right) return []
      return Array.from(right.querySelectorAll<HTMLButtonElement>('button')).map(btn => btn.getAttribute('aria-label'))
    })
    expect(headerRightOrder).toEqual(['翻译设置', '打开或收起 AI 对话助手', '切换阅读主题'])
    await expect(page.locator('.application-update-notice')).toHaveCount(0)

    // 2. 应用设置位于左侧栏独立底脚栏最左边；无可用更新时右侧不渲染更新胶囊
    const footer = page.getByTestId('library-footer')
    await expect(footer).toBeVisible()
    const footerSettingsBtn = page.getByTestId('library-app-settings-btn')
    await expect(footerSettingsBtn).toBeVisible()
    await expect(page.getByRole('button', { name: '应用设置', exact: true })).toHaveCount(1)
    await expect(page.getByTestId('library-update-pill')).toHaveCount(0)

    const footerBox = (await footer.boundingBox())!
    const settingsBox = (await footerSettingsBtn.boundingBox())!
    expect(settingsBox.x - footerBox.x).toBeLessThanOrEqual(4)

    // 3. 收起左侧栏时，顶栏左侧导航组补出唯一的应用设置入口，避免被锁在设置外
    await page.getByRole('button', { name: '切换文献库侧边栏', exact: true }).click()
    await expect(page.getByTestId('library-app-settings-btn')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '应用设置', exact: true })).toHaveCount(1)
    await page.getByRole('button', { name: '切换文献库侧边栏', exact: true }).click()
    await expect(footerSettingsBtn).toBeVisible()

    // 4. 导入合成 PDF 后，提示胶囊停靠在分类文献栏底部、严格位于「当前查看」上方且与首篇文献卡片零重叠
    await importFixture(app, page, 'verification/layout-analysis/two-column-academic-fixture.pdf')
    const toast = page.getByTestId('library-floating-toast')
    await expect(toast).toBeVisible()
    const geometry = await page.evaluate(() => {
      const tree = document.querySelector<HTMLElement>('.library-folder-tree')!.getBoundingClientRect()
      const toastRect = document.querySelector<HTMLElement>('[data-testid="library-floating-toast"]')!.getBoundingClientRect()
      const currentRect = document.querySelector<HTMLElement>('[data-testid="current-viewing-section"]')!.getBoundingClientRect()
      const cardRect = document.querySelector<HTMLElement>('.document-entry')!.getBoundingClientRect()
      const footerRect = document.querySelector<HTMLElement>('[data-testid="library-footer"]')!.getBoundingClientRect()
      return {
        insideTree: toastRect.top >= tree.top - 1 && toastRect.bottom <= tree.bottom + 1,
        aboveCurrent: toastRect.bottom <= currentRect.top + 1,
        noCardOverlap: toastRect.bottom <= cardRect.top + 1,
        footerBelowCurrent: footerRect.top >= currentRect.bottom - 1
      }
    })
    expect(geometry).toEqual({
      insideTree: true,
      aboveCurrent: true,
      noCardOverlap: true,
      footerBelowCurrent: true
    })

    // 5. 提示胶囊仍在显示时，首篇文献的收藏按钮即可直接悬停并点击（零拦截）
    const firstCard = page.locator('.document-entry').first()
    await firstCard.hover()
    await firstCard.getByRole('button', { name: /^收藏 / }).click()
    await expect(firstCard.getByRole('button', { name: /^取消收藏 / })).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await running.app.close()
  }
})
