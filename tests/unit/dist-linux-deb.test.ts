import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Header } from 'tar'
import { normalizeTarGzModes } from '../../scripts/dist-linux'
import { writePortableDeb } from '../../scripts/portable-deb'
import { describe, expect, it } from 'vitest'
import {
  LINUX_DEB_DEPENDS,
  buildControlFile,
  buildDesktopEntry,
  buildPostinstScript,
  buildPostrmScript,
  buildWrapperScript,
  parseDebCliArgs,
  validatePng256
} from '../../scripts/dist-linux-deb'

describe('scripts/dist-linux-deb 辅助逻辑', () => {
  it('修正合成 Linux 归档的受限权限，不改变模块内容或重复改写正常归档', async () => {
    const root = await mkdtemp(join(tmpdir(), 'foliopair-tar-unit-'))
    const path = join(root, 'synthetic.tar.gz')
    try {
      const tar = Buffer.alloc(7 * 512)
      const modulePath = 'Foliopair/resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/linux-x64.node'
      const payload = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3])
      new Header({ path: 'Foliopair/', type: 'Directory', size: 0, mode: 0o700 }).encode(tar, 0)
      new Header({ path: modulePath, type: 'File', size: payload.length, mode: 0o600 }).encode(tar, 512)
      payload.copy(tar, 1024)
      new Header({ path: 'Foliopair/resources/app.asar', type: 'File', size: 1, mode: 0o600 }).encode(tar, 1536)
      await writeFile(path, gzipSync(tar))
      await normalizeTarGzModes(path, new Set())
      const archive = await readFile(path)
      const normalized = gunzipSync(archive)
      expect(new Header(normalized)).toMatchObject({ mode: 0o755, cksumValid: true })
      expect(new Header(normalized, 512)).toMatchObject({ path: modulePath, mode: 0o755, cksumValid: true })
      expect(normalized.subarray(1024, 1024 + payload.length)).toEqual(payload)
      expect(new Header(normalized, 1536)).toMatchObject({ mode: 0o644, cksumValid: true })
      await normalizeTarGzModes(path, new Set())
      expect(await readFile(path)).toEqual(archive)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('合成载荷验证 deb 2.0 成员顺序、对齐、root 所有权和可执行位，拒绝越界路径', async () => {
    const root = await mkdtemp(join(tmpdir(), 'foliopair-deb-unit-'))
    const target = join(root, 'test.deb')
    const file = { path: 'opt/Foliopair/foliopair', contents: Buffer.from('synthetic'), mode: 0o755 }
    try {
      await writePortableDeb(target, [{ ...file, path: 'control', mode: 0o644 }], [file])
      const bytes = await readFile(target)
      expect(bytes.subarray(0, 8).toString()).toBe('!<arch>\n')
      let offset = 8
      for (const name of ['debian-binary', 'control.tar.gz', 'data.tar.gz']) {
        expect(bytes.subarray(offset, offset + 16).toString().trim()).toBe(name)
        expect(bytes.subarray(offset + 58, offset + 60).toString()).toBe('`\n')
        const size = Number(bytes.subarray(offset + 48, offset + 58).toString())
        const payload = bytes.subarray(offset + 60, offset + 60 + size)
        if (name === 'debian-binary') expect(payload.toString()).toBe('2.0\n')
        else {
          const tar = gunzipSync(payload)
          const control = name === 'control.tar.gz'
          if (!control) {
            expect(new Header(tar)).toMatchObject({ path: './opt/', mode: 0o755, type: 'Directory' })
            expect(new Header(tar, 512)).toMatchObject({ path: './opt/Foliopair/', mode: 0o755, type: 'Directory' })
          }
          const start = control ? 0 : 1024
          expect(new Header(tar, start)).toMatchObject({
            cksumValid: true, path: control ? './control' : './' + file.path,
            mode: control ? 0o644 : 0o755, uid: 0, gid: 0, size: file.contents.length
          })
          expect(tar.subarray(start + 512, start + 512 + file.contents.length)).toEqual(file.contents)
        }
        offset += 60 + size + size % 2
      }
      expect(offset).toBe(bytes.length)
      await expect(writePortableDeb(target, [], [{ ...file, path: '../escape' }])).rejects.toThrow('归档成员')
      expect(await readFile(target)).toEqual(bytes)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('parseDebCliArgs 返回默认路径并支持自定义参数与 --help', () => {
    expect(parseDebCliArgs([], '0.1.0')).toEqual({
      fromTar: 'release/Foliopair-0.1.0-linux-x64.tar.gz',
      output: 'release/Foliopair-0.1.0-linux-x64.deb',
      icon: 'build/icon.png',
      help: false
    })

    expect(
      parseDebCliArgs(
        ['--from-tar', '/tmp/a.tar.gz', '--output', '/tmp/out.deb', '--icon', 'custom.png', '--help'],
        '0.1.0'
      )
    ).toEqual({
      fromTar: '/tmp/a.tar.gz',
      output: '/tmp/out.deb',
      icon: 'custom.png',
      help: true
    })

    expect(() => parseDebCliArgs(['--unknown'], '0.1.0')).toThrow(/未知参数/)
    expect(() => parseDebCliArgs(['--output'], '0.1.0')).toThrow(/缺少有效路径值/)
  })

  it('生成的包装脚本、桌面条目、控制文件与维护脚本均为 LF 且无 CRLF', () => {
    const files = [
      buildWrapperScript(),
      buildDesktopEntry(),
      buildControlFile('0.1.0', 349032),
      buildPostinstScript(),
      buildPostrmScript()
    ]

    for (const content of files) {
      expect(content).not.toContain('\r')
      expect(content.endsWith('\n')).toBe(true)
    }

    expect(buildWrapperScript()).toBe('#!/bin/sh\nexec /opt/Foliopair/foliopair "$@"\n')
    expect(buildDesktopEntry()).toContain('Name=Foliopair\n')
    expect(buildDesktopEntry()).toContain('Exec=/opt/Foliopair/foliopair %U\n')
    expect(buildDesktopEntry()).toContain('MimeType=application/pdf;\n')

    const control = buildControlFile('0.1.0', 349032)
    expect(control).toContain('Package: paperflow\n')
    expect(control).toContain('Version: 0.1.0\n')
    expect(control).toContain('Architecture: amd64\n')
    expect(control).toContain('Installed-Size: 349032\n')
    expect(control).toContain(`Depends: ${LINUX_DEB_DEPENDS}\n`)

    expect(buildPostinstScript()).toContain('chown root:root /opt/Foliopair/chrome-sandbox')
    expect(buildPostinstScript()).toContain('chmod 4755 /opt/Foliopair/chrome-sandbox')
    expect(buildPostrmScript()).toContain('update-desktop-database -q /usr/share/applications')
  })

  it('buildControlFile 拒绝非法版本号与 Installed-Size', () => {
    expect(() => buildControlFile('', 100)).toThrow()
    expect(() => buildControlFile('0.1.0\nbad', 100)).toThrow()
    expect(() => buildControlFile('0.1.0', 0)).toThrow()
    expect(() => buildControlFile('0.1.0', -10)).toThrow()
  })

  it('validatePng256 通过真实 build/icon.png 校验并拒绝非法 PNG', async () => {
    const iconBytes = await readFile(resolve('build/icon.png'))
    expect(validatePng256(iconBytes)).toEqual({ width: 256, height: 256 })

    expect(() => validatePng256(new Uint8Array(10))).toThrow()
    const badMagic = new Uint8Array(24)
    expect(() => validatePng256(badMagic)).toThrow(/PNG/)
  })
})
