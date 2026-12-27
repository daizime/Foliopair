import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LibraryDatabase } from '../../src/main/services/database'
import { DocumentService } from '../../src/main/services/document-service'
import { LiteratureSearchService } from '../../src/main/services/literature-search-service'
import { TranslationService } from '../../src/main/services/translation-service'
import { extractAcademicUrlFromText } from '../../src/renderer/src/features/library/web-url-detect'
import {
  formatRelatedPapersMessage,
  parseAiRelatedPaperCandidates,
  parseRelatedPapersFromContent,
  type RecommendedRelatedPaper
} from '../../src/shared/related-papers'

// 合成素材：以下测试数据、虚拟服务响应与推荐样例均为测试构造的合成素材

describe('AI related-papers recommendation, verification & URL helpers (合成素材)', () => {
  it('parseAiRelatedPaperCandidates parses fenced/plain JSON, deduplicates titles, and strips unsafe URLs', () => {
    const raw = [
      'Here are the recommended papers:',
      '```json',
      JSON.stringify({
        topicSummary: '围绕分布式共享内存并发控制机制',
        papers: [
          {
            title: 'DecLock: Decentralized Coordination on Disaggregated Memory',
            authors: ['Hanze Zhang', 'Ke Cheng'],
            year: 2026,
            venue: 'PVLDB',
            doi: 'https://doi.org/10.14778/3819518.3819548',
            url: 'javascript:alert(1)',
            reason: '提出去中心化队列锁，与本文研究对象直接相关。'
          },
          {
            title: 'declock decentralized coordination on disaggregated memory',
            authors: ['Duplicate Author'],
            year: 2026,
            reason: '重复条目应当去重。'
          },
          {
            title: 'Sherman: A Write-Optimized Distributed B+Tree Index on Disaggregated Memory',
            authors: 'Qing Wang, Youyou Lu, Jiwu Shu',
            year: '2022',
            arxivId: 'arXiv:2201.00001v2',
            url: 'https://arxiv.org/abs/2201.00001v2',
            reason: '早期的分离式内存树索引工作。'
          }
        ]
      }),
      '```'
    ].join('\n')

    const parsed = parseAiRelatedPaperCandidates(raw)
    expect(parsed.topicSummary).toBe('围绕分布式共享内存并发控制机制')
    expect(parsed.candidates).toHaveLength(2)
    expect(parsed.candidates[0]).toMatchObject({
      doi: '10.14778/3819518.3819548',
      url: null,
      year: 2026
    })
    expect(parsed.candidates[1]).toMatchObject({
      authors: ['Qing Wang', 'Youyou Lu', 'Jiwu Shu'],
      arxivId: '2201.00001v2',
      year: 2022,
      url: 'https://arxiv.org/abs/2201.00001v2'
    })
  })

  it('formatRelatedPapersMessage & parseRelatedPapersFromContent round-trip and sanitize untrusted links', () => {
    const papers: RecommendedRelatedPaper[] = [
      {
        id: 'oa-1',
        title: 'Synthetic OpenAlex Verified Study',
        authors: ['Alice Synthetic'],
        year: 2025,
        venue: 'ICLR',
        doi: '10.1000/oa-1',
        arxivId: null,
        reason: '合成推荐理由：对照基线方法。',
        verificationStatus: 'verified-oa',
        verificationNote: '已通过 OpenAlex 核验真实条目与开放获取 PDF',
        pdfUrl: 'https://arxiv.org/pdf/2501.00001.pdf',
        landingUrl: 'https://arxiv.org/abs/2501.00001',
        citationCount: 12,
        source: 'openalex'
      }
    ]

    const formatted = formatRelatedPapersMessage({
      topicSummary: '合成主题总结',
      papers
    })
    expect(formatted).not.toContain('正在同步检索 OpenAlex 与 arXiv 学术库')
    expect(formatted).toContain('```foliopair-papers')

    const hacked = formatted.replace('https://arxiv.org/pdf/2501.00001.pdf', 'file:///C:/secret.pdf')
    const parsed = parseRelatedPapersFromContent(hacked)
    expect(parsed.payload).not.toBeNull()
    expect(parsed.textBefore).toContain('合成主题总结')
    expect(parsed.payload?.papers[0].pdfUrl).toBeNull()
    expect(parsed.payload?.papers[0].verificationStatus).toBe('verified-paywall')
  })

  it('verifyRecommendedPapers classifies verified-oa, verified-paywall, and rejects hallucinated papers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'paperflow-rec-verify-'))
    const db = new LibraryDatabase(join(dir, 'library.sqlite'))
    const documents = new DocumentService(db, join(dir, 'lib'), async () => 1)

    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (reqUrl.pathname === '/openalex/works') {
        const q = (reqUrl.searchParams.get('search') ?? '').toLowerCase()
        if (q.includes('synthetic open access paper')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              results: [
                {
                  id: 'https://openalex.org/W_OA',
                  doi: 'https://doi.org/10.1000/synthetic-oa',
                  title: 'Synthetic Open Access Paper on Reader Alignment',
                  publication_year: 2025,
                  cited_by_count: 42,
                  open_access: { is_oa: true },
                  best_oa_location: {
                    pdf_url: `${serverOrigin}/pdfs/verified.pdf`,
                    landing_page_url: `${serverOrigin}/landing/verified`,
                    source: { display_name: 'VLDB (合成)' }
                  },
                  authorships: [{ author: { display_name: 'Verified Author' } }]
                }
              ]
            })
          )
          return
        }
        if (q.includes('synthetic paywalled ieee')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              results: [
                {
                  id: 'https://openalex.org/W_PAYWALL',
                  doi: 'https://doi.org/10.1000/synthetic-paywall',
                  title: 'Synthetic Paywalled IEEE Benchmark Study',
                  publication_year: 2024,
                  cited_by_count: 19,
                  open_access: { is_oa: false },
                  best_oa_location: null,
                  primary_location: {
                    landing_page_url: `${serverOrigin}/paywall/article`,
                    pdf_url: null,
                    source: { display_name: 'IEEE TKDE (合成)' }
                  },
                  authorships: [{ author: { display_name: 'Paywall Author' } }]
                }
              ]
            })
          )
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ results: [] }))
        return
      }
      if (reqUrl.pathname === '/arxiv/api/query') {
        res.writeHead(200, { 'Content-Type': 'application/atom+xml' })
        res.end('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>')
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()))
    const port = (server.address() as { port: number }).port
    const serverOrigin = `http://127.0.0.1:${port}`

    try {
      const litService = new LiteratureSearchService({
        database: db,
        documents,
        openAlexBaseUrl: `${serverOrigin}/openalex`,
        arxivBaseUrl: `${serverOrigin}/arxiv`,
        allowInsecureTestBase: serverOrigin
      })

      const verified = await litService.verifyRecommendedPapers([
        {
          title: 'Synthetic Open Access Paper on Reader Alignment',
          authors: ['AI Guessed Author'],
          year: 2023,
          venue: 'Guessed Venue',
          doi: null,
          arxivId: null,
          url: `${serverOrigin}/wrong-ai-link`,
          reason: '验证 OpenAlex OA PDF 替换并保留推荐理由。'
        },
        {
          title: 'Synthetic Paywalled IEEE Benchmark Study',
          authors: [],
          year: null,
          venue: '',
          doi: null,
          arxivId: null,
          url: null,
          reason: '验证闭源付费墙文献标为需认证页面。'
        },
        {
          title: 'Completely Hallucinated Fake Paper Title 2099',
          authors: ['Ghost Writer'],
          year: 2099,
          venue: 'PhantomConf',
          doi: null,
          arxivId: null,
          url: `${serverOrigin}/pdfs/invented-fake.pdf`,
          reason: '测试未核验条目绝不伪造 OA 直链。'
        }
      ])

      expect(verified).toHaveLength(3)
      expect(verified[0]).toMatchObject({
        verificationStatus: 'verified-oa',
        pdfUrl: `${serverOrigin}/pdfs/verified.pdf`,
        authors: ['Verified Author'],
        year: 2025,
        citationCount: 42,
        reason: '验证 OpenAlex OA PDF 替换并保留推荐理由。'
      })
      expect(verified[1]).toMatchObject({
        verificationStatus: 'verified-paywall',
        pdfUrl: null,
        landingUrl: `${serverOrigin}/paywall/article`,
        doi: '10.1000/synthetic-paywall'
      })
      expect(verified[2]).toMatchObject({
        verificationStatus: 'unverified',
        pdfUrl: null,
        source: 'ai-only'
      })
    } finally {
      db.close()
      await new Promise<void>(resolveClose => server.close(() => resolveClose()))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('TranslationService.runAcademicSkill handles related-papers without raw JSON streaming and persists cards', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'paperflow-skill-rec-'))
    const db = new LibraryDatabase(join(dir, 'library.sqlite'))

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'cmpl-rec',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  topicSummary: '双栏结构解析相关论文（合成素材）',
                  papers: [
                    {
                      title: 'Synthetic Verified Related Work',
                      authors: ['Linus Mock'],
                      year: 2025,
                      venue: 'ACL',
                      doi: '10.1000/mock-rel',
                      arxivId: '',
                      url: 'https://example.org/mock-rel',
                      reason: '直接探讨跨栏句子级对齐。'
                    }
                  ]
                })
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )

    try {
      const translations = new TranslationService({
        database: db,
        safeStorage: {
          isEncryptionAvailable: () => true,
          getSelectedStorageBackend: () => 'gnome_libsecret',
          encryptString: s => Buffer.from(s),
          decryptString: b => b.toString('utf8')
        },
        fetchImpl: fakeFetch
      })
      await translations.saveSettings({
        provider: 'openai-compatible',
        targetLanguage: 'zh-CN',
        glossary: [],
        openai: {
          baseUrl: 'https://api.openai.com/v1',
          model: 'mock-model',
          apiKey: 'sk-test-1234567890'
        },
        cli: { preset: 'codex', command: 'codex', model: '', extraArgs: [], timeoutSec: 60 }
      })

      const streamEvents: string[] = []
      const res = await translations.runAcademicSkill(
        {
          requestId: 'req-related-1',
          sessionKey: 'workspace:general',
          skill: 'related-papers',
          scope: 'active',
          contexts: [
            {
              documentId: '11111111-1111-4111-8111-111111111111',
              title: 'Synthetic Host Paper',
              pageNumber: 1,
              excerpt: 'Two-column PDF'
            }
          ]
        },
        (_delta, fullText) => streamEvents.push(fullText),
        {
          verifyRelatedPapers: async candidates =>
            candidates.map((cand, i) => ({
              id: `verified-${i}`,
              title: cand.title,
              authors: cand.authors,
              year: cand.year,
              venue: cand.venue,
              doi: cand.doi,
              arxivId: cand.arxivId,
              reason: cand.reason,
              verificationStatus: 'verified-oa',
              verificationNote: '已核验 OA PDF',
              pdfUrl: 'https://arxiv.org/pdf/2501.00099.pdf',
              landingUrl: 'https://arxiv.org/abs/2501.00099',
              citationCount: 88,
              source: 'arxiv'
            }))
        }
      )

      expect(streamEvents).toEqual([])
      expect(res.relatedPapers?.papers).toHaveLength(1)
      expect(res.assistantMessage.content).toContain('```foliopair-papers')

      const history = db.listChatMessages('workspace:general')
      expect(history).toHaveLength(2)
      const parsedFromDb = parseRelatedPapersFromContent(history[1].content)
      expect(parsedFromDb.payload?.papers[0].verificationStatus).toBe('verified-oa')
    } finally {
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('extractAcademicUrlFromText recognizes academic URLs/DOIs/arXiv IDs and rejects prose', () => {
    expect(extractAcademicUrlFromText('https://arxiv.org/abs/2501.00099')).toBe('https://arxiv.org/abs/2501.00099')
    expect(extractAcademicUrlFromText('doi:10.1145/3654600')).toBe('10.1145/3654600')
    expect(extractAcademicUrlFromText('2501.00099v1')).toBe('2501.00099v1')
    expect(extractAcademicUrlFromText('arxiv:2501.00099')).toBe('2501.00099')
    expect(extractAcademicUrlFromText('javascript:alert(1)')).toBeNull()
    expect(extractAcademicUrlFromText('line1\nline2')).toBeNull()
    expect(extractAcademicUrlFromText('ordinary copied sentence from paper')).toBeNull()
  })

  it('verifyRecommendedPapers prefers open repository PDF in OpenAlex locations[] over 403 publisher host (合成素材)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'paperflow-rec-mirrors-'))
    const db = new LibraryDatabase(join(dir, 'library.sqlite'))
    const documents = new DocumentService(db, join(dir, 'lib'), async () => 1)

    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (reqUrl.pathname.startsWith('/openalex/works/https://doi.org/10.1145/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'https://openalex.org/W_MULTI_LOC',
            doi: 'https://doi.org/10.1145/3342195.9999999',
            title: 'Synthetic Far Memory Multi-Location Paper',
            publication_year: 2020,
            cited_by_count: 50,
            open_access: { is_oa: true },
            best_oa_location: {
              pdf_url: 'https://dl.acm.org/doi/pdf/10.1145/3342195.9999999',
              landing_page_url: 'https://doi.org/10.1145/3342195.9999999',
              source: { display_name: 'EuroSys', type: 'conference' }
            },
            locations: [
              {
                pdf_url: 'https://dl.acm.org/doi/pdf/10.1145/3342195.9999999',
                landing_page_url: 'https://doi.org/10.1145/3342195.9999999',
                source: { display_name: 'EuroSys', type: 'conference' }
              },
              {
                pdf_url: 'https://arxiv.org/pdf/2003.00001.pdf',
                landing_page_url: 'https://arxiv.org/abs/2003.00001',
                source: { display_name: 'arXiv (Cornell University)', type: 'repository' }
              }
            ],
            authorships: [{ author: { display_name: 'Mirror Author' } }]
          })
        )
        return
      }
      if (reqUrl.pathname.startsWith('/openalex/works/https://doi.org/10.1109/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'https://openalex.org/W_ACM_ONLY',
            doi: 'https://doi.org/10.1109/9999999',
            title: 'Synthetic Publisher-Only Paper',
            publication_year: 2022,
            cited_by_count: 12,
            open_access: { is_oa: true },
            best_oa_location: {
              pdf_url: 'https://dl.acm.org/doi/pdf/10.1109/9999999',
              landing_page_url: 'https://doi.org/10.1109/9999999',
              source: { display_name: 'IEEE', type: 'journal' }
            },
            authorships: [{ author: { display_name: 'Publisher Author' } }]
          })
        )
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ results: [] }))
    })

    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen()))
    const serverOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    try {
      const litService = new LiteratureSearchService({
        database: db,
        documents,
        openAlexBaseUrl: `${serverOrigin}/openalex`,
        arxivBaseUrl: `${serverOrigin}/arxiv`,
        allowInsecureTestBase: serverOrigin
      })
      const res = await litService.verifyRecommendedPapers([
        {
          title: 'Synthetic Far Memory Multi-Location Paper',
          authors: [],
          year: 2020,
          venue: 'EuroSys',
          doi: '10.1145/3342195.9999999',
          arxivId: null,
          url: null,
          reason: '优先选择开放仓储镜像。'
        },
        {
          title: 'Synthetic Publisher-Only Paper',
          authors: [],
          year: 2022,
          venue: 'IEEE',
          doi: '10.1109/9999999',
          arxivId: null,
          url: null,
          reason: '无其他镜像时保留原开放链接。'
        }
      ])

      expect(res[0]).toMatchObject({
        verificationStatus: 'verified-oa',
        pdfUrl: 'https://arxiv.org/pdf/2003.00001.pdf'
      })
      expect(res[1]).toMatchObject({
        verificationStatus: 'verified-oa',
        pdfUrl: 'https://dl.acm.org/doi/pdf/10.1109/9999999'
      })
    } finally {
      db.close()
      await new Promise<void>(resolveClose => server.close(() => resolveClose()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})
