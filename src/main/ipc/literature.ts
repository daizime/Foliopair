import { shell } from 'electron'
import { CHANNELS } from '../../shared/contracts'
import {
  enrichCitationArgsSchema,
  importLiteraturePdfArgsSchema,
  openExternalUrlArgsSchema,
  searchLiteratureArgsSchema,
  summarizeLiteratureAbstractArgsSchema
} from '../../shared/schemas'
import { validateExternalBrowserUrl } from '../services/literature-http'
import type { LiteratureSearchService } from '../services/literature-search-service'
import type { RegisterHandler } from './types'

export function registerLiterature(
  handle: RegisterHandler,
  literatureSearch?: LiteratureSearchService
): void {
  if (literatureSearch) {
    handle(CHANNELS.searchLiterature, async (_window, args) => {
      const [input] = searchLiteratureArgsSchema.parse(args)
      return literatureSearch.search(input)
    })
    handle(CHANNELS.importLiteraturePdf, async (_window, args) => {
      const [input] = importLiteraturePdfArgsSchema.parse(args)
      return literatureSearch.importPaperPdf(input)
    })
    handle(CHANNELS.summarizeLiteratureAbstract, async (_window, args) => {
      const [input] = summarizeLiteratureAbstractArgsSchema.parse(args)
      return literatureSearch.summarizeAbstract(input)
    })
    handle(CHANNELS.enrichCitationMetadata, async (_window, args) => {
      const [input] = enrichCitationArgsSchema.parse(args)
      return literatureSearch.enrichCitation(input)
    })
  }

  handle(CHANNELS.openExternalUrl, async (_window, args) => {
    const [rawUrl] = openExternalUrlArgsSchema.parse(args)
    const validated = await validateExternalBrowserUrl(rawUrl)
    await shell.openExternal(validated.toString())
  })
}
