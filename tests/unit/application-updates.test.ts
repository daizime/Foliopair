import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ApplicationUpdates } from '../../src/main/services/application-updates'
import {
  DISMISSED_UPDATE_VERSION_KEY,
  isUpdateNoticeDismissed,
  readDismissedUpdateVersion,
  writeDismissedUpdateVersion
} from '../../src/renderer/src/features/workspace/update-dismissal'

const releases = 'https://github.com/daizime/Foliopair/releases'
const installerName = 'Foliopair-0.10.0-win-x64-setup.exe'
const syntheticInstaller = '合成安装包载荷，仅用于校验下载路径'
const redirect = (location: string): Response => new Response(null, { status: 302, headers: { location } })

function fakeRelease(contents: string = syntheticInstaller) {
  const digest = createHash('sha256').update(syntheticInstaller).digest('hex')
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    if (url.endsWith('/latest')) return redirect(`${releases}/tag/v0.10.0`)
    if (url.endsWith('SHA256SUMS-v0.10.0.txt')) return new Response(`${digest}  ${installerName}\n`)
    if (url.endsWith(installerName)) return redirect('https://release-assets.githubusercontent.com/synthetic-installer')
    if (url.endsWith('/synthetic-installer')) return new Response(init?.method === 'HEAD' ? null : contents)
    throw new Error('未预期的请求')
  })
}

describe('启动检查与安装包下载', () => {
  it('检查只读取版本、清单和安装包头，用户选择更新时才请求安装包内容', async () => {
    const request = fakeRelease()
    const updates = new ApplicationUpdates('0.9.9', 'win-x64-setup.exe', true, request)
    const check = updates.check()
    expect(updates.check()).toBe(check)
    await expect(check).resolves.toEqual({ status: 'available', currentVersion: '0.9.9', latestVersion: '0.10.0', canInstall: true })
    expect(request).toHaveBeenCalledTimes(4)
    expect(request.mock.calls[2][1]?.method).toBe('HEAD')
    expect(request.mock.calls[3][1]?.method).toBe('HEAD')
    const root = await mkdtemp(join(tmpdir(), 'foliopair-update-test-'))
    try {
      const installer = join(root, 'installer.exe')
      await updates.downloadInstaller(installer)
      expect(await readFile(installer, 'utf8')).toBe(syntheticInstaller)
      expect(request).toHaveBeenCalledTimes(6)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('同名摘要冲突或最终地址失效时不提供更新，不获取安装包正文', async () => {
    for (const conflict of [true, false]) {
      const fake = fakeRelease()
      const updates = new ApplicationUpdates('0.9.9', 'win-x64-setup.exe', true, async (input, init) => {
        if (conflict && String(input).endsWith('.txt')) {
          return new Response(['1', '2'].map(ch => ch.repeat(64) + '  ' + installerName).join('\n'))
        }
        if (String(input).endsWith('/synthetic-installer')) {
          expect(init?.method).toBe('HEAD')
          return new Response(null, { status: 404 })
        }
        return fake(input, init)
      })
      await expect(updates.check()).resolves.toMatchObject({
        status: 'error', message: expect.stringContaining(conflict ? '冲突' : '不可下载')
      })
      expect(updates.downloadUrl).toBeUndefined()
    }
  })

  it('版本较旧时只请求版本，同样的软件版本不重复更新', async () => {
    for (const currentVersion of ['0.10.0', '1.0.0']) {
      const request = fakeRelease()
      const updates = new ApplicationUpdates(currentVersion, 'win-x64-setup.exe', true, request)
      await expect(updates.check()).resolves.toEqual({ status: 'current', currentVersion })
      expect(request).toHaveBeenCalledTimes(1)
    }
  })

  it('拒绝非官方的重定向以及错误摘要，摘要不符时删除临时安装包', async () => {
    const request = vi.fn<typeof fetch>(async input => String(input).endsWith('/latest')
      ? redirect(`${releases}/tag/v0.10.0`) : redirect('https://outside.example/sha256'))
    const denied = new ApplicationUpdates('0.9.9', 'win-x64-setup.exe', true, request)
    await expect(denied.check()).resolves.toMatchObject({ status: 'error' })
    expect(request).toHaveBeenCalledTimes(2)

    const root = await mkdtemp(join(tmpdir(), 'foliopair-update-test-'))
    try {
      const installer = join(root, 'installer.exe')
      const updates = new ApplicationUpdates('0.9.9', 'win-x64-setup.exe', true, fakeRelease('错误的合成内容'))
      await updates.check()
      await expect(updates.downloadInstaller(installer)).rejects.toThrow('SHA-256')
      await expect(readFile(installer)).rejects.toHaveProperty('code', 'ENOENT')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('持久记录已忽略的版本号，同一版本不再重复弹窗，更新版本发布后会再次提醒', () => {
    const store = new Map<string, string>()
    const memoryStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, value) }
    }

    expect(readDismissedUpdateVersion(memoryStorage)).toBeNull()
    expect(isUpdateNoticeDismissed(
      { status: 'available', currentVersion: '0.2.2', latestVersion: '0.10.0', canInstall: true },
      readDismissedUpdateVersion(memoryStorage)
    )).toBe(false)

    writeDismissedUpdateVersion('0.10.0', memoryStorage)
    expect(store.get(DISMISSED_UPDATE_VERSION_KEY)).toBe('0.10.0')

    const persisted = readDismissedUpdateVersion(memoryStorage)
    expect(isUpdateNoticeDismissed(
      { status: 'available', currentVersion: '0.2.2', latestVersion: '0.10.0', canInstall: true },
      persisted
    )).toBe(true)
    expect(isUpdateNoticeDismissed(
      { status: 'available', currentVersion: '0.2.2', latestVersion: '0.10.1', canInstall: true },
      persisted
    )).toBe(false)
    expect(isUpdateNoticeDismissed({ status: 'current', currentVersion: '0.10.0' }, persisted)).toBe(false)
    expect(isUpdateNoticeDismissed({ status: 'error', currentVersion: '0.2.2', message: 'net' }, persisted)).toBe(false)
    expect(isUpdateNoticeDismissed(undefined, persisted)).toBe(false)
  })
})
