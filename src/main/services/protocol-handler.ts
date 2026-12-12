import { hasControlCharacters, type ProtocolOpenUrlEvent } from '../../shared/contracts'
import { validateExternalHttpsUrl } from './literature-http'

/** 校验并解析 foliopair://open?... 自定义协议链接。仅允许合法 HTTPS 目标地址。 */
export function parseFoliopairProtocolUrl(
  raw: string,
  allowInsecureTestBase?: string
): ProtocolOpenUrlEvent | null {
  const trimmed = raw.trim()
  if (!trimmed || hasControlCharacters(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  if (parsed.protocol !== 'foliopair:' || parsed.hostname.toLowerCase() !== 'open') {
    return null
  }
  const extraPath = parsed.pathname.replace(/^\/+|\/+$/g, '')
  if (extraPath.length > 0) return null

  const rawTarget = parsed.searchParams.get('url')?.trim() ?? ''
  if (!rawTarget || rawTarget.length > 1500 || hasControlCharacters(rawTarget)) {
    return null
  }

  let validatedTarget: string
  try {
    validatedTarget = validateExternalHttpsUrl(rawTarget, allowInsecureTestBase).toString()
  } catch {
    return null
  }

  const rawTitle = parsed.searchParams.get('title')
  const cleanedTitle = rawTitle
    ? Array.from(rawTitle)
        .filter(ch => {
          const code = ch.charCodeAt(0)
          return code > 0x1f && code !== 0x7f
        })
        .join('')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240)
    : ''

  const mode = parsed.searchParams.get('mode')?.trim().toLowerCase()
  return {
    url: validatedTarget,
    ...(cleanedTitle ? { title: cleanedTitle } : {}),
    temporary: mode !== 'library'
  }
}

/** 从进程启动参数（或 second-instance argv）中提取首个合法 foliopair:// 协议请求。 */
export function extractProtocolUrlFromArgv(
  argv: readonly string[],
  allowInsecureTestBase?: string
): ProtocolOpenUrlEvent | null {
  for (const arg of argv) {
    if (typeof arg !== 'string') continue
    if (!/^foliopair:\/\//i.test(arg.trim())) continue
    const parsed = parseFoliopairProtocolUrl(arg, allowInsecureTestBase)
    if (parsed) return parsed
  }
  return null
}
