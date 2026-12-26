import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { request as requestHttp, type IncomingMessage } from 'node:http'
import { Agent, request as requestHttps } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { Readable } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'

export type PublicAddressResolver = (hostname: string) => Promise<LookupAddress[]>
export type LocalInterfacesProvider = () => NodeJS.Dict<NetworkInterfaceInfo[]>
export interface LiteratureRequestOptions {
  method?: 'GET' | 'POST'
  body?: string
}
export interface LiteratureProxyTransport {
  hasSystemProxy(url: URL): Promise<boolean>
  fetchThroughProxy(
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal,
    options?: LiteratureRequestOptions
  ): Promise<Response | null>
}

const DENIED_ADDRESS = '拒绝访问本机、内网或保留地址。'

let configuredProxyTransport: LiteratureProxyTransport | null = null

export function configureLiteratureProxyTransport(transport: LiteratureProxyTransport | null): void {
  configuredProxyTransport = transport
}

/** 仅依据首条代理指令判断是否直连，避免 `PROXY 127.0.0.1:7897; DIRECT` 被误判为直连。 */
export function isDirectProxyRule(proxyRule: string | null | undefined): boolean {
  if (!proxyRule) return true
  const firstDirective = proxyRule
    .split(';')
    .map(part => part.trim())
    .find(Boolean)
  return !firstDirective || /^DIRECT$/i.test(firstDirective)
}

// 将 IANA 非公网地址、广播和组播排除在学术请求之外。
const blocked = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as const) {
  blocked.addSubnet(address, prefix, 'ipv4')
}
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]
] as const) {
  blocked.addSubnet(address, prefix, 'ipv6')
}

// 只使用当前的 IPv6 全球单播范围，排除映射、链路本地和转换地址。
const globalUnicastV6 = new BlockList()
globalUnicastV6.addSubnet('2000::', 3, 'ipv6')
const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::1', 'ipv6')
// Clash / Mihomo / sing-box / v2rayN 等本机 TUN 代理的 Fake-IP 默认地址段（RFC 2544）。
const fakeIpRange = new BlockList()
fakeIpRange.addSubnet('198.18.0.0', 15, 'ipv4')
const TUN_INTERFACE_NAME_RE =
  /^(?:utun\d+|tun\d+|meta|clash|mihomo|sing-?box|wintun|v2ray|nekobox|nekoray|surge|shadowrocket|flclash|hiddify|xray)(?:$|[\s._-])/i
const TUN_INTERFACE_TOKEN_RE = /\b(?:wintun|sing-?box|mihomo|clash|v2rayn?|nekobox)\b/i

const resolveAddresses: PublicAddressResolver = hostname => lookup(hostname, { all: true })

function unbracket(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '')
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blocked.check(address, 'ipv4')
  return family === 6 && !address.includes('%') &&
    globalUnicastV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6')
}

interface LocalNetworkState {
  hasActiveTun: boolean
  localAddresses: Set<string>
}

function inspectLocalNetworkInterfaces(
  getInterfaces: LocalInterfacesProvider = networkInterfaces
): LocalNetworkState {
  const localAddresses = new Set<string>()
  let hasActiveTun = false
  let table: NodeJS.Dict<NetworkInterfaceInfo[]>
  try {
    table = getInterfaces()
  } catch {
    return { hasActiveTun, localAddresses }
  }
  for (const [ifaceName, entries] of Object.entries(table)) {
    if (!entries) continue
    const matchesTunName = TUN_INTERFACE_NAME_RE.test(ifaceName) || TUN_INTERFACE_TOKEN_RE.test(ifaceName)
    for (const entry of entries) {
      if (entry.internal) continue
      const familyStr = String(entry.family)
      if (familyStr !== 'IPv4' && familyStr !== '4') continue
      localAddresses.add(entry.address)
      if (matchesTunName || fakeIpRange.check(entry.address, 'ipv4')) {
        hasActiveTun = true
      }
    }
  }
  return { hasActiveTun, localAddresses }
}

/**
 * 仅当本机存在活跃的虚拟 TUN 网卡（含 `198.18.0.0/15` 地址或常见 TUN 虚拟接口名）
 * 且请求目标为域名（非字面 IP）时，放行代理 DNS 分配的 Fake-IP（排除本机网卡自身 IP
 * 与网络/广播地址），真实连接仍强制 HTTPS + 严格 CA 域名证书校验，且仍拒绝私网/回环。
 */
function isAllowedResolvedAddress(
  hostname: string,
  address: string,
  family: number,
  getLocalNetState: () => LocalNetworkState
): boolean {
  if (family !== isIP(address)) return false
  if (isPublicAddress(address)) return true
  if (family !== 4 || isIP(unbracket(hostname)) !== 0 || !fakeIpRange.check(address, 'ipv4')) {
    return false
  }
  if (address === '198.18.0.0' || address === '198.19.255.255') return false
  const state = getLocalNetState()
  return state.hasActiveTun && !state.localAddresses.has(address)
}

function isConfiguredLoopback(url: URL, allowInsecureTestBase?: string): boolean {
  if (!allowInsecureTestBase || !['http:', 'https:'].includes(url.protocol)) return false
  const address = unbracket(url.hostname)
  const version = isIP(address)
  if (version === 0 || !loopback.check(address, version === 4 ? 'ipv4' : 'ipv6')) return false
  try {
    const testBase = new URL(allowInsecureTestBase)
    return url.origin === testBase.origin && !testBase.username && !testBase.password
  } catch {
    return false
  }
}

/** 校验 URL 结构和字面地址。域名另由调用方在 DNS 或实际连接时复核。 */
export function validateExternalHttpsUrl(rawUrl: string, allowInsecureTestBase?: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    throw new Error('外部链接格式无效。')
  }
  if (url.username || url.password) throw new Error('外部链接不允许携带内嵌凭据。')
  if (isConfiguredLoopback(url, allowInsecureTestBase)) return url
  if (url.protocol !== 'https:') throw new Error('仅支持访问 HTTPS 安全学术链接。')

  const host = unbracket(url.hostname).replace(/\.$/, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      (isIP(host) !== 0 && !isPublicAddress(host))) {
    throw new Error(DENIED_ADDRESS)
  }
  return url
}

async function getPublicAddresses(
  hostname: string,
  resolve: PublicAddressResolver,
  getInterfaces: LocalInterfacesProvider = networkInterfaces
): Promise<LookupAddress[]> {
  let addresses: LookupAddress[]
  try {
    addresses = await resolve(hostname)
  } catch {
    // 系统解析错误（如 ENOTFOUND / EAI_AGAIN）是英文原始文本，统一换成可读提示。
    throw new Error(`未能解析学术链接域名「${hostname}」，请检查网络连接后重试。`)
  }
  if (addresses.length === 0) throw new Error('未能解析学术链接域名。')
  let cachedLocalNetState: LocalNetworkState | null = null
  const getLocalNetState = (): LocalNetworkState => {
    if (cachedLocalNetState === null) {
      cachedLocalNetState = inspectLocalNetworkInterfaces(getInterfaces)
    }
    return cachedLocalNetState
  }
  if (addresses.some(({ address, family }) => !isAllowedResolvedAddress(hostname, address, family, getLocalNetState))) {
    throw new Error(DENIED_ADDRESS)
  }
  return addresses
}

/** 操作系统连接直接使用返回的同批已核验地址，不再独立解析域名。 */
export function createPublicLookup(
  resolve: PublicAddressResolver = resolveAddresses,
  getInterfaces: LocalInterfacesProvider = networkInterfaces
): LookupFunction {
  return (hostname, options, callback) => {
    const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family
    void getPublicAddresses(hostname, resolve, getInterfaces).then(addresses => {
      const eligible = family ? addresses.filter(address => address.family === family) : addresses
      if (eligible.length === 0) {
        callback(new Error('未找到匹配协议族的公网地址。'), '')
      } else if (options.all) {
        callback(null, eligible)
      } else {
        callback(null, eligible[0].address, eligible[0].family)
      }
    }, error => {
      callback(error instanceof Error ? error : new Error('未能解析学术链接域名。'), '')
    })
  }
}

async function resolveDestination(
  url: URL,
  resolve: PublicAddressResolver,
  getInterfaces: LocalInterfacesProvider
): Promise<string> {
  const host = unbracket(url.hostname)
  if (isIP(host) !== 0) return host
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('解析学术链接域名超时。')), 5000)
  })
  try {
    const addresses = await Promise.race([getPublicAddresses(host, resolve, getInterfaces), timeout])
    return (addresses.find(entry => entry.family === 4) ?? addresses[0]).address
  } finally {
    clearTimeout(timer)
  }
}

/** 系统代理只接收已核验的目标 IP，TLS 证书校验和 HTTP Host 仍使用原站域名。 */
export async function requestViaLiteratureProxy(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  rule: string,
  options?: LiteratureRequestOptions
): Promise<Response> {
  signal.throwIfAborted()
  const destination = validateExternalHttpsUrl(url.toString())
  const route = rule.split(';').map(item => item.trim()).find(Boolean) ?? ''
  const match = /^(PROXY|HTTPS)\s+(\[[\da-f:]+\]|[\w.-]+):(\d{1,5})$/i.exec(route)
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) {
    throw new Error('学术抓取需要 HTTP 或 HTTPS 系统代理，请检查代理设置。')
  }
  const proxy = new URL(`${match[1].toUpperCase() === 'HTTPS' ? 'https' : 'http'}://${match[2]}:${match[3]}`)
  const hostname = await resolveDestination(destination, resolveAddresses, networkInterfaces)
  signal.throwIfAborted()
  const agent = new Agent({ proxyEnv: { HTTPS_PROXY: proxy.href }, keepAlive: false })
  return sendLiteratureRequest(destination, headers, signal, { agent, hostname }, options)
}

/** 仅检查交给系统浏览器的首个地址。浏览器自己的解析与重定向不由应用代理。 */
export async function validateExternalBrowserUrl(
  rawUrl: string,
  resolve: PublicAddressResolver = resolveAddresses,
  getInterfaces: LocalInterfacesProvider = networkInterfaces,
  proxyTransport: LiteratureProxyTransport | null = configuredProxyTransport
): Promise<URL> {
  const url = validateExternalHttpsUrl(rawUrl)
  try {
    await resolveDestination(url, resolve, getInterfaces)
    return url
  } catch (error) {
    if (error instanceof Error && error.message !== DENIED_ADDRESS && proxyTransport) {
      const proxied = await proxyTransport.hasSystemProxy(url).catch(() => false)
      if (proxied) return url
    }
    throw error
  }
}

function createResponse(message: IncomingMessage): Response {
  const status = message.statusCode
  if (status === undefined || status < 200 || status > 599) throw new Error('远端返回了无效的 HTTP 状态。')
  const headers = new Headers()
  for (const [name, value] of Object.entries(message.headers)) {
    if (typeof value === 'string') headers.set(name, value)
    else if (value) for (const entry of value) headers.append(name, entry)
  }
  if ([204, 205, 304].includes(status)) {
    message.resume()
    return new Response(null, { status, headers })
  }

  let stream: Readable = message
  const encoding = headers.get('content-encoding')?.trim().toLowerCase()
  if (encoding && encoding !== 'identity') {
    const decoder = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip()
      : encoding === 'br' ? createBrotliDecompress()
        : encoding === 'deflate' ? createInflate()
          : null
    if (!decoder) throw new Error('远端使用了不受支持的响应压缩格式。')
    message.on('error', error => decoder.destroy(error))
    decoder.once('close', () => { if (!message.readableEnded) message.destroy() })
    stream = message.pipe(decoder)
    headers.delete('content-encoding')
    headers.delete('content-length')
  }

  const body = Readable.toWeb(stream, { type: 'bytes' }) as ReadableStream<Uint8Array>
  return new Response(body, { status, headers })
}

export async function requestLiteratureResponse(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  allowInsecureTestBase?: string,
  options?: LiteratureRequestOptions
): Promise<Response> {
  const destination = validateExternalHttpsUrl(url.toString(), allowInsecureTestBase)
  if (configuredProxyTransport && !isConfiguredLoopback(destination, allowInsecureTestBase)) {
    const proxied = await configuredProxyTransport.fetchThroughProxy(destination, headers, signal, options)
    if (proxied !== null) return proxied
  }
  return sendLiteratureRequest(destination, headers, signal, undefined, options)
}

function sendLiteratureRequest(
  destination: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  proxy?: { agent: Agent; hostname: string },
  options?: LiteratureRequestOptions
): Promise<Response> {
  const request = destination.protocol === 'http:' ? requestHttp : requestHttps
  const method = options?.method ?? 'GET'
  const bodyBuffer = options?.body !== undefined ? Buffer.from(options.body, 'utf8') : undefined
  const mergedHeaders: Record<string, string> = {
    'Accept-Encoding': 'identity',
    ...headers,
    Host: destination.host
  }
  if (bodyBuffer !== undefined && !Object.keys(mergedHeaders).some(key => key.toLowerCase() === 'content-length')) {
    mergedHeaders['Content-Length'] = String(bodyBuffer.byteLength)
  }
  return new Promise((resolve, reject) => {
    // 使用原 URL 保留 Host 和 TLS 域名校验。禁用池化，确保每次连接核验 DNS。
    const req = request(destination, {
      method,
      ...(proxy
        ? { ...proxy, servername: isIP(unbracket(destination.hostname)) ? '' : destination.hostname }
        : { agent: false as const, lookup: createPublicLookup() }),
      ...(destination.protocol === 'https:' ? { rejectUnauthorized: true } : {}),
      headers: mergedHeaders,
      signal
    }, message => {
      try {
        resolve(createResponse(message))
      } catch (error) {
        message.destroy()
        reject(error)
      }
    })
    req.once('error', reject)
    if (bodyBuffer !== undefined) {
      req.end(bodyBuffer)
    } else {
      req.end()
    }
  })
}
