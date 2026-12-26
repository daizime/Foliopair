import { createServer } from 'node:http'
import type { LookupAddress, LookupOptions } from 'node:dns'
import { describe, expect, it, vi } from 'vitest'
import {
  configureLiteratureProxyTransport,
  createPublicLookup,
  isDirectProxyRule,
  requestLiteratureResponse,
  requestViaLiteratureProxy,
  validateExternalBrowserUrl,
  validateExternalHttpsUrl,
  type LiteratureProxyTransport,
  type LocalInterfacesProvider,
  type PublicAddressResolver
} from '../../src/main/services/literature-http'

const resolveDns = vi.hoisted(() => vi.fn<(hostname: string, options: { all: true }) => Promise<LookupAddress[]>>())
vi.mock('node:dns/promises', () => ({ lookup: resolveDns }))

const syntheticHost = 'academic.example.invalid'
const publicAddresses: LookupAddress[] = [
  { address: '8.8.8.8', family: 4 },
  { address: '2606:4700::1111', family: 6 }
]

function resolveForConnection(
  resolve: PublicAddressResolver,
  options: LookupOptions,
  getInterfaces?: LocalInterfacesProvider
) {
  return new Promise<{ addresses: string | LookupAddress[]; family?: number }>((done, reject) => {
    createPublicLookup(resolve, getInterfaces)(syntheticHost, options, (error, addresses, family) => {
      if (error) reject(error)
      else done({ addresses, family })
    })
  })
}

describe('学术链接的公网访问边界（合成 DNS）', () => {
  it.each([
    '127.0.0.1', '169.254.0.1', '100.64.0.1', '224.0.0.1',
    '[::]', '[::1]', '[::ffff:127.0.0.1]', '[fe90::1]', '[fd00::1]', '[2002::1]'
  ])('拒绝非公网地址 %s', address => {
    expect(() => validateExternalHttpsUrl('https://' + address + '/document.pdf')).toThrow(/拒绝访问/)
  })

  it('测试豁免只接受指定的本机 IP、协议和端口且仍拒绝凭据', () => {
    const base = 'http://127.0.0.1:4444'
    expect(validateExternalHttpsUrl(base + '/works', base).origin).toBe(base)
    expect(() => validateExternalHttpsUrl('http://127.0.0.1:4445/works', base)).toThrow(/HTTPS/)
    expect(() => validateExternalHttpsUrl('http://anon@127.0.0.1:4444/works', base)).toThrow(/凭据/)
    const domain = 'http://' + syntheticHost
    expect(() => validateExternalHttpsUrl(domain, domain)).toThrow(/HTTPS/)
    expect(() => validateExternalHttpsUrl('https://localhost./works')).toThrow(/拒绝访问/)
  })

  it('实际连接使用解析器提供的已核验结果并遵循协议族和 all 选项', async () => {
    const resolve = vi.fn<PublicAddressResolver>().mockResolvedValue(publicAddresses)
    await expect(resolveForConnection(resolve, { all: true })).resolves.toEqual({ addresses: publicAddresses })
    await expect(resolveForConnection(resolve, { family: 'IPv6' })).resolves.toEqual({
      addresses: publicAddresses[1].address, family: 6
    })
    expect(resolve.mock.calls).toEqual([[syntheticHost], [syntheticHost]])
  })

  it('即使请求只选 IPv6，也拒绝包含非公网 IPv4 的混合响应', async () => {
    const resolve = vi.fn<PublicAddressResolver>().mockResolvedValue([
      publicAddresses[1], { address: '10.0.0.8', family: 4 }
    ])
    await expect(resolveForConnection(resolve, { family: 6 })).rejects.toThrow(/拒绝访问/)
    await expect(validateExternalBrowserUrl('https://' + syntheticHost, resolve)).rejects.toThrow(/拒绝访问/)
  })

  it('无响应地址或地址族自相矛盾时终止', async () => {
    await expect(resolveForConnection(async () => [], { all: true })).rejects.toThrow(/未能解析/)
    await expect(resolveForConnection(async () => [{ address: '8.8.8.8', family: 6 }], { all: true }))
      .rejects.toThrow(/拒绝访问/)
  })

  it('DNS 查询本身失败时给出中文提示，不外泄系统原始错误文本', async () => {
    const resolve = vi.fn<PublicAddressResolver>().mockRejectedValue(
      Object.assign(new Error('getaddrinfo ENOTFOUND ' + syntheticHost), { code: 'ENOTFOUND' })
    )
    const expected = '未能解析学术链接域名「' + syntheticHost + '」，请检查网络连接后重试。'
    await expect(resolveForConnection(resolve, { all: true })).rejects.toThrow(expected)
    await expect(validateExternalBrowserUrl('https://' + syntheticHost, resolve)).rejects.toThrow(expected)
  })

  it('真实 HTTPS 请求的 socket lookup 拒绝合成的内网解析结果，仅调用一次 DNS', async () => {
    resolveDns.mockClear().mockResolvedValue([{ address: '192.168.1.2', family: 4 }])
    await expect(requestLiteratureResponse(
      new URL('https://' + syntheticHost + '/document.pdf'), {}, AbortSignal.timeout(2000)
    )).rejects.toThrow(/拒绝访问/)
    expect(resolveDns).toHaveBeenCalledExactlyOnceWith(syntheticHost, { all: true })
  })

  it('本机 TUN Fake-IP (198.18.0.0/15) 仅在存在活跃 TUN 虚拟网卡且目标为域名时放行，且仍拒绝字面 IP、本机 TUN IP 与私网', async () => {
    const noTun: LocalInterfacesProvider = () => ({})
    const activeTun: LocalInterfacesProvider = () => ({
      Meta: [{
        address: '198.18.0.1',
        netmask: '255.255.255.252',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: false,
        cidr: '198.18.0.1/30'
      }]
    })
    const fakeIpResolver = vi.fn<PublicAddressResolver>().mockResolvedValue([{ address: '198.18.1.9', family: 4 }])

    // 字面 198.18.x.x URL 始终拒绝
    expect(() => validateExternalHttpsUrl('https://198.18.0.1/doc.pdf')).toThrow(/拒绝访问/)
    expect(() => validateExternalHttpsUrl('https://198.18.1.9/doc.pdf')).toThrow(/拒绝访问/)

    // 无本机 TUN 网卡时，198.18.1.9 作为 RFC2544 保留段继续拒绝
    await expect(resolveForConnection(fakeIpResolver, { family: 4 }, noTun)).rejects.toThrow(/拒绝访问/)
    await expect(validateExternalBrowserUrl('https://' + syntheticHost, fakeIpResolver, noTun)).rejects.toThrow(/拒绝访问/)

    // 存在活跃 TUN 网卡且请求为域名时，放行代理分配的 Fake-IP
    await expect(resolveForConnection(fakeIpResolver, { family: 4 }, activeTun)).resolves.toEqual({
      addresses: '198.18.1.9',
      family: 4
    })
    await expect(validateExternalBrowserUrl('https://' + syntheticHost, fakeIpResolver, activeTun)).resolves.toBeInstanceOf(URL)

    // 仍拒绝解析为本机 TUN 网卡自身 IP、网络/广播地址、私网/回环或混合污染响应
    for (const badAddr of ['198.18.0.1', '198.18.0.0', '198.19.255.255', '10.0.0.8', '127.0.0.1', '192.168.1.2']) {
      const badResolver: PublicAddressResolver = async () => [{ address: badAddr, family: 4 }]
      await expect(resolveForConnection(badResolver, { family: 4 }, activeTun)).rejects.toThrow(/拒绝访问/)
      await expect(validateExternalBrowserUrl('https://' + syntheticHost, badResolver, activeTun)).rejects.toThrow(/拒绝访问/)
    }
    const mixedResolver: PublicAddressResolver = async () => [
      { address: '198.18.1.9', family: 4 },
      { address: '192.168.1.2', family: 4 }
    ]
    await expect(resolveForConnection(mixedResolver, { family: 4 }, activeTun)).rejects.toThrow(/拒绝访问/)

    // 直接传入字面 IP 主机名给 lookup 时也拒绝
    await new Promise<void>((done, reject) => {
      createPublicLookup(fakeIpResolver, activeTun)('198.18.1.9', { family: 4 }, error => {
        try {
          expect(error?.message).toMatch(/拒绝访问/)
          done()
        } catch (err) {
          reject(err)
        }
      })
    })
  })

  it('兼容虚拟网卡 IP 处于 172.19.x.x 且 Fake-IP 为 198.18.x.x 的 sing-box/v2rayN TUN，同时普通物理网卡主机仍拒绝 198.18.x.x', async () => {
    const singBoxTun: LocalInterfacesProvider = () => ({
      singbox_tun: [{
        address: '172.19.0.1',
        netmask: '255.255.255.252',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal: false,
        cidr: '172.19.0.1/30'
      }],
      WLAN: [{
        address: '10.61.149.185',
        netmask: '255.255.0.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:01',
        internal: false,
        cidr: '10.61.149.185/16'
      }]
    })
    const regularHost: LocalInterfacesProvider = () => ({
      WLAN: [{
        address: '10.61.149.185',
        netmask: '255.255.0.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:01',
        internal: false,
        cidr: '10.61.149.185/16'
      }],
      'VMware Network Adapter VMnet1': [{
        address: '192.168.147.1',
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:02',
        internal: false,
        cidr: '192.168.147.1/24'
      }]
    })

    const fakeIpResolver: PublicAddressResolver = async () => [{ address: '198.18.1.9', family: 4 }]
    await expect(resolveForConnection(fakeIpResolver, { family: 4 }, singBoxTun)).resolves.toEqual({
      addresses: '198.18.1.9',
      family: 4
    })
    await expect(validateExternalBrowserUrl('https://' + syntheticHost, fakeIpResolver, singBoxTun)).resolves.toBeInstanceOf(URL)

    for (const badAddr of ['172.19.0.1', '192.168.1.2', '10.0.0.8', '127.0.0.1']) {
      const badResolver: PublicAddressResolver = async () => [{ address: badAddr, family: 4 }]
      await expect(resolveForConnection(badResolver, { family: 4 }, singBoxTun)).rejects.toThrow(/拒绝访问/)
      await expect(validateExternalBrowserUrl('https://' + syntheticHost, badResolver, singBoxTun)).rejects.toThrow(/拒绝访问/)
    }
    expect(() => validateExternalHttpsUrl('https://198.18.1.9/paper.pdf')).toThrow(/拒绝访问/)

    await expect(resolveForConnection(fakeIpResolver, { family: 4 }, regularHost)).rejects.toThrow(/拒绝访问/)
    await expect(validateExternalBrowserUrl('https://' + syntheticHost, fakeIpResolver, regularHost)).rejects.toThrow(/拒绝访问/)
  })

  it('代理遇到非公网或无法解析的地址时拒绝请求，不降级到未校验的路由', async () => {
    const request = (rule: string) => requestViaLiteratureProxy(
      new URL('https://' + syntheticHost + '/paper.pdf'), {}, AbortSignal.timeout(2000), rule
    )
    resolveDns.mockResolvedValueOnce([{ address: '10.0.0.8', family: 4 }])
    await expect(request('PROXY proxy.example.invalid:8080')).rejects.toThrow(/拒绝访问/)
    for (const suffix of ['; DIRECT', '']) {
      resolveDns.mockRejectedValueOnce(new Error('synthetic DNS unavailable'))
      await expect(request('PROXY proxy.example.invalid:8080' + suffix)).rejects.toThrow(/未能解析/)
    }
    await expect(request('SOCKS5 127.0.0.1:1080')).rejects.toThrow(/系统代理/)
  })

  it('本地合成代理只收到已核验的 IP 和端口，禁止二次解析目标域名', async () => {
    const server = createServer()
    let target = ''
    server.on('connect', (request, socket) => {
      target = request.url ?? ''
      socket.end('HTTP/1.1 502 Synthetic\r\n\r\n')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('合成代理未监听')
      resolveDns.mockClear().mockResolvedValueOnce(publicAddresses)
      await expect(requestViaLiteratureProxy(
        new URL('https://' + syntheticHost + ':8443/paper.pdf'), {}, AbortSignal.timeout(2000),
        'PROXY 127.0.0.1:' + address.port
      )).rejects.toThrow(/502/)
      expect(target).toEqual(publicAddresses[0].address + ':8443')
      expect(resolveDns).toHaveBeenCalledTimes(1)
    } finally {
      server.close()
    }
  })

  it('isDirectProxyRule 与系统代理传输器在保障 SSRF 边界的同时支持无本地直连 DNS 的代理环境', async () => {
    expect(isDirectProxyRule(undefined)).toBe(true)
    expect(isDirectProxyRule('')).toBe(true)
    expect(isDirectProxyRule('DIRECT')).toBe(true)
    expect(isDirectProxyRule('DIRECT; PROXY 127.0.0.1:7897')).toBe(true)
    expect(isDirectProxyRule('PROXY 127.0.0.1:7897; DIRECT')).toBe(false)
    expect(isDirectProxyRule('SOCKS5 127.0.0.1:1080')).toBe(false)

    const fetchThroughProxy = vi.fn<LiteratureProxyTransport['fetchThroughProxy']>(
      async () => new Response('proxied-ok', { status: 200 })
    )
    const hasSystemProxy = vi.fn<LiteratureProxyTransport['hasSystemProxy']>(async () => true)
    configureLiteratureProxyTransport({ hasSystemProxy, fetchThroughProxy })

    try {
      resolveDns.mockClear()
      // 字面内网 IP 与非 HTTPS 在进入代理前就会被拒绝
      await expect(
        requestLiteratureResponse(new URL('http://' + syntheticHost + '/a.pdf'), {}, AbortSignal.timeout(2000))
      ).rejects.toThrow(/HTTPS/)
      await expect(
        requestLiteratureResponse(new URL('https://127.0.0.1/a.pdf'), {}, AbortSignal.timeout(2000))
      ).rejects.toThrow(/拒绝访问/)
      expect(fetchThroughProxy).not.toHaveBeenCalled()

      // 合法外部 HTTPS 域名：经代理传输器直接返回，无需本地 DNS
      const res = await requestLiteratureResponse(
        new URL('https://' + syntheticHost + '/paper.pdf'),
        { Accept: 'application/json' },
        AbortSignal.timeout(2000)
      )
      expect(await res.text()).toBe('proxied-ok')
      expect(fetchThroughProxy).toHaveBeenCalledTimes(1)
      expect(resolveDns).not.toHaveBeenCalled()

      // 本地 loopback 测试豁免跳过代理通道（直连本地测试服务器，不触发系统代理）
      fetchThroughProxy.mockClear()
      await requestLiteratureResponse(
        new URL('http://127.0.0.1:65534/mock'),
        {},
        AbortSignal.timeout(500),
        'http://127.0.0.1:65534'
      ).catch(() => {})
      expect(fetchThroughProxy).not.toHaveBeenCalled()

      // 当代理判定为直连 (返回 null) 时，回退至本地 socket DNS 校验并拦下内网地址
      fetchThroughProxy.mockResolvedValueOnce(null)
      resolveDns.mockResolvedValueOnce([{ address: '192.168.1.2', family: 4 }])
      await expect(
        requestLiteratureResponse(new URL('https://' + syntheticHost + '/paper.pdf'), {}, AbortSignal.timeout(2000))
      ).rejects.toThrow(/拒绝访问/)
      expect(resolveDns).toHaveBeenCalledTimes(1)

      // 外部浏览器校验：本地 ENOTFOUND + 存在系统代理时放行合法外部域名；但 DENIED_ADDRESS 永不绕过
      const enotfoundResolver: PublicAddressResolver = async () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND ' + syntheticHost), { code: 'ENOTFOUND' })
      }
      await expect(
        validateExternalBrowserUrl('https://' + syntheticHost, enotfoundResolver, () => ({}))
      ).resolves.toBeInstanceOf(URL)

      const internalResolver: PublicAddressResolver = async () => [{ address: '10.0.0.8', family: 4 }]
      await expect(
        validateExternalBrowserUrl('https://' + syntheticHost, internalResolver, () => ({}))
      ).rejects.toThrow(/拒绝访问/)
    } finally {
      configureLiteratureProxyTransport(null)
    }
  })

  it('支持在受控边界内发送 POST 表单请求并透传 options 给代理传输层', async () => {
    const received: Array<{ method?: string; body: string; contentType?: string }> = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', chunk => chunks.push(Buffer.from(chunk)))
      req.on('end', () => {
        received.push({
          method: req.method,
          body: Buffer.concat(chunks).toString('utf8'),
          contentType: req.headers['content-type']
        })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
    try {
      const res = await requestLiteratureResponse(
        new URL(`${base}/translate`),
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        AbortSignal.timeout(2000),
        base,
        { method: 'POST', body: 'text=hello&to=zh-Hans' }
      )
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
      expect(received).toEqual([
        {
          method: 'POST',
          body: 'text=hello&to=zh-Hans',
          contentType: 'application/x-www-form-urlencoded'
        }
      ])
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
