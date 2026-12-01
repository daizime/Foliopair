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
