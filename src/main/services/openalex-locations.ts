export interface RewrittenAcademicPdfTarget {
  pdfUrl: string
  landingUrl: string
  titleHint?: string
}

export interface OpenAlexLocationLike {
  pdf_url?: string | null
  landing_page_url?: string | null
  source?: { display_name?: string | null; type?: string | null } | null
}

export interface OpenAlexWorkLocations {
  open_access?: { is_oa?: boolean; oa_url?: string | null } | null
  best_oa_location?: OpenAlexLocationLike | null
  primary_location?: OpenAlexLocationLike | null
  locations?: readonly OpenAlexLocationLike[] | null
}

const BOT_WALLED_PUBLISHER_HOSTS = [
  'dl.acm.org',
  'ieeexplore.ieee.org',
  'sciencedirect.com',
  'onlinelibrary.wiley.com',
  'link.springer.com',
  'tandfonline.com',
  'journals.sagepub.com',
  'academic.oup.com',
  'nature.com',
  'jstor.org'
] as const

const FRIENDLY_REPOSITORY_HOSTS = [
  'arxiv.org',
  'aclanthology.org',
  'openreview.net',
  'usenix.org',
  'proceedings.mlr.press',
  'proceedings.neurips.cc',
  'openaccess.thecvf.com',
  'vldb.org',
  'pmc.ncbi.nlm.nih.gov',
  'europepmc.org',
  'hal.science',
  'escholarship.org',
  'zenodo.org',
  'osf.io'
] as const

function matchesHostSuffix(hostname: string, candidate: string): boolean {
  return hostname === candidate || hostname.endsWith(`.${candidate}`)
}

function classifyHostTier(hostname: string, sourceType?: string | null): 1 | 2 | 3 {
  const host = hostname.toLowerCase().replace(/^www\./, '')
  if (BOT_WALLED_PUBLISHER_HOSTS.some(domain => matchesHostSuffix(host, domain))) {
    return 3
  }
  if (
    FRIENDLY_REPOSITORY_HOSTS.some(domain => matchesHostSuffix(host, domain)) ||
    sourceType?.trim().toLowerCase() === 'repository'
  ) {
    return 1
  }
  return 2
}

/** 对已知开放学术站点 URL 做直链归一化（arXiv / OpenReview / ACL Anthology）。 */
export function rewriteKnownAcademicPdfUrl(rawUrl: string): RewrittenAcademicPdfTarget | null {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null

  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (host === 'arxiv.org') {
    const absMatch = /^\/abs\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)\/?$/i.exec(url.pathname)
    if (absMatch) {
      const id = absMatch[1]
      return { pdfUrl: `https://arxiv.org/pdf/${id}.pdf`, landingUrl: `https://arxiv.org/abs/${id}` }
    }
    const pdfMatch = /^\/pdf\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)(?:\.pdf)?\/?$/i.exec(url.pathname)
    if (pdfMatch) {
      const id = pdfMatch[1]
      return { pdfUrl: `https://arxiv.org/pdf/${id}.pdf`, landingUrl: `https://arxiv.org/abs/${id}` }
    }
  }

  if (host === 'openreview.net') {
    const id = url.searchParams.get('id')?.trim()
    if (id && /^(\/forum|\/pdf)\/?$/i.test(url.pathname)) {
      const encoded = encodeURIComponent(id)
      return {
        pdfUrl: `https://openreview.net/pdf?id=${encoded}`,
        landingUrl: `https://openreview.net/forum?id=${encoded}`
      }
    }
  }

  if (host === 'aclanthology.org') {
    const cleanPath = url.pathname.replace(/^\/+|\/+$/g, '')
    if (cleanPath && !cleanPath.includes('/')) {
      if (/\.pdf$/i.test(cleanPath)) {
        const stem = cleanPath.replace(/\.pdf$/i, '')
        return {
          pdfUrl: `https://aclanthology.org/${cleanPath}`,
          landingUrl: `https://aclanthology.org/${stem}/`
        }
      }
      if (/^\d{4}\.[a-z0-9.-]+$/i.test(cleanPath) || /^[a-z]\d{2}-\d{4}$/i.test(cleanPath)) {
        return {
          pdfUrl: `https://aclanthology.org/${cleanPath}.pdf`,
          landingUrl: `https://aclanthology.org/${cleanPath}/`
        }
      }
    }
  }

  return null
}

/**
 * 从 OpenAlex 作品的多个位置记录中提取并排序开放获取 PDF 候选链接：
 * 优先选择无反爬墙的预印本与机构仓储镜像（Tier 1），其次普通开放链接（Tier 2），
 * 最后保留高概率触发 403 的出版商门户（Tier 3）作兜底回退。
 */
export function selectPreferredOpenAlexPdfUrls(work: OpenAlexWorkLocations): string[] {
  const candidates = new Map<string, { url: string; tier: 1 | 2 | 3; order: number }>()
  let seq = 0

  const addCandidate = (rawUrl: string | null | undefined, sourceType?: string | null): void => {
    const trimmed = rawUrl?.trim()
    if (!trimmed) return
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) return
    const normalizedUrl = parsed.toString()
    const tier = classifyHostTier(parsed.hostname, sourceType)
    const existing = candidates.get(normalizedUrl)
    if (existing) {
      if (tier < existing.tier) existing.tier = tier
      return
    }
    candidates.set(normalizedUrl, { url: normalizedUrl, tier, order: seq++ })
  }

  const addLocation = (loc: OpenAlexLocationLike | null | undefined): void => {
    if (!loc) return
    const sourceType = loc.source?.type
    if (loc.pdf_url) {
      addCandidate(loc.pdf_url, sourceType)
    }
    if (loc.landing_page_url) {
      const rewritten = rewriteKnownAcademicPdfUrl(loc.landing_page_url)
      if (rewritten) {
        addCandidate(rewritten.pdfUrl, sourceType)
      }
    }
  }

  addLocation(work.best_oa_location)
  if (Array.isArray(work.locations)) {
    for (const loc of work.locations) {
      addLocation(loc)
    }
  }
  addLocation(work.primary_location)

  const oaUrl = work.open_access?.oa_url?.trim()
  if (oaUrl) {
    const rewrittenOa = rewriteKnownAcademicPdfUrl(oaUrl)
    if (rewrittenOa) {
      addCandidate(rewrittenOa.pdfUrl)
    } else {
      try {
        const parsedOa = new URL(oaUrl)
        if (/\.pdf(?:$|[?#])/i.test(parsedOa.pathname)) {
          addCandidate(parsedOa.toString())
        }
      } catch {
        // ignore invalid oa_url
      }
    }
  }

  return Array.from(candidates.values())
    .sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.order - b.order))
    .map(item => item.url)
}
