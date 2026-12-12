import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import type { ApplicationUpdateStatus } from '../../shared/contracts'

const RELEASES = 'https://github.com/daizime/Foliopair/releases'
const ASSET_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const MAX_INSTALLER_BYTES = 512 * 1024 * 1024

export type UpdatePackage = 'win-x64-setup.exe' | 'linux-x64.deb' | 'linux-x64.tar.gz'
interface ReleasePackage { url: string; sha256: string }

function isNewer(candidate: string, current: string): boolean {
  if (!VERSION.test(candidate) || !VERSION.test(current)) throw new Error('发行版本号格式无效。')
  const currentParts = current.split('.').map(Number)
  for (const [index, part] of candidate.split('.').map(Number).entries()) {
    if (part !== currentParts[index]) return part > currentParts[index]
  }
  return false
}

function trustedAssetUrl(url: URL): boolean {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && ASSET_HOSTS.has(url.hostname)
}

export class ApplicationUpdates {
  private candidate: ReleasePackage | undefined
  private pendingCheck: Promise<ApplicationUpdateStatus> | undefined

  constructor(
    private readonly currentVersion: string,
    private readonly packageName: UpdatePackage | undefined,
    private readonly canInstall: boolean,
    private readonly fetchRelease: typeof fetch = fetch
  ) {}

  check(): Promise<ApplicationUpdateStatus> {
    this.pendingCheck ??= this.checkRelease().finally(() => { this.pendingCheck = undefined })
    return this.pendingCheck
  }

  get downloadUrl(): string | undefined { return this.candidate?.url }

  private async followAssetRedirects(asset: string, signal: AbortSignal, method: 'GET' | 'HEAD' = 'GET'): Promise<Response> {
    let url = new URL(asset)
    for (let hop = 0; hop <= 4; hop++) {
      if (!trustedAssetUrl(url)) throw new Error('更新下载地址校验失败。')
      const response = await this.fetchRelease(url, { method, redirect: 'manual', signal, cache: 'no-store' })
      const location = response.headers.get('location')
      if (response.status < 300 || response.status >= 400 || !location) return response
      await response.body?.cancel()
      url = new URL(location, url)
    }
    throw new Error('更新下载重定向次数过多。')
  }

  private async checkRelease(): Promise<ApplicationUpdateStatus> {
    const base = { currentVersion: this.currentVersion }
    if (!this.packageName) return { ...base, status: 'unsupported' }
    const signal = AbortSignal.timeout(12_000)
    try {
      const response = await this.fetchRelease(`${RELEASES}/latest`, { redirect: 'manual', signal, cache: 'no-store' })
      const location = response.headers.get('location')
      await response.body?.cancel()
      const tagPrefix = `${RELEASES}/tag/v`
      if (!location || !location.startsWith(tagPrefix) || response.status < 300 || response.status >= 400) {
        throw new Error('无法读取 GitHub 发行版本。')
      }
      const latestVersion = location.slice(tagPrefix.length)
      if (!isNewer(latestVersion, this.currentVersion)) {
        this.candidate = undefined
        return { ...base, status: 'current' }
      }
      const name = `Foliopair-${latestVersion}-${this.packageName}`
      const release = `${RELEASES}/download/v${latestVersion}`
      const url = `${release}/${name}`
      const manifest = await this.followAssetRedirects(`${release}/SHA256SUMS-v${latestVersion}.txt`, signal)
      if (!manifest.ok || !manifest.body) {
        await manifest.body?.cancel()
        throw new Error('新版尚未提供安装包校验清单。')
      }
      const reader = manifest.body.getReader()
      const pieces: Uint8Array[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > 16_384) throw new Error('安装包校验清单过大。')
          pieces.push(value)
        }
      } finally {
        await reader.cancel()
      }
      const digests = Buffer.concat(pieces).toString('utf8').split(/\r?\n/)
        .map(line => /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(line.trim()))
        .flatMap(match => match?.[2] === name ? [match[1].toLowerCase()] : [])
      const [sha256] = digests
      if (!sha256) throw new Error('新版尚未提供适用于本平台的安装包。')
      if (digests.some(digest => digest !== sha256)) throw new Error('同一安装包的校验摘要存在冲突。')
      const asset = await this.followAssetRedirects(url, signal, 'HEAD')
      await asset.body?.cancel()
      if (!asset.ok || Number(asset.headers.get('content-length')) > MAX_INSTALLER_BYTES) {
        throw new Error('新版安装包尚不可下载。')
      }
      const status = { ...base, status: 'available', latestVersion, canInstall: this.canInstall } as const
      this.candidate = { url, sha256 }
      return status
    } catch (error) {
      this.candidate = undefined
      const message = error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')
        ? '无法连接 GitHub 检查更新，请稍后重试。'
        : error instanceof Error ? error.message : '检查更新失败。'
      return { ...base, status: 'error', message }
    }
  }

  async downloadInstaller(target: string): Promise<void> {
    const candidate = this.candidate
    if (!this.canInstall || !candidate) throw new Error('请先检查更新。')
    const signal = AbortSignal.timeout(10 * 60 * 1000)
    const response = await this.followAssetRedirects(candidate.url, signal)
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_INSTALLER_BYTES) {
      await response.body?.cancel()
      throw new Error('无法下载新版安装包。')
    }
    const hash = createHash('sha256')
    let size = 0
    const checksum = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > MAX_INSTALLER_BYTES) return callback(new Error('安装包超过下载大小限制。'))
        hash.update(chunk)
        callback(null, chunk)
      }
    })
    const file = createWriteStream(target, { flags: 'wx', mode: 0o600, flush: true })
    let created = false
    file.on('open', () => { created = true })
    try {
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), checksum, file, { signal })
      if (hash.digest('hex') !== candidate.sha256) throw new Error('新版安装包的 SHA-256 校验失败。')
    } catch (error) {
      if (created) await unlink(target).catch(() => {})
      throw error
    }
  }
}
