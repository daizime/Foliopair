import type { GlossaryEntry } from '../../../../shared/contracts'
import { matchesFormulaPlaceholders } from '../../../../shared/formula-placeholders'

function numbers(text: string) {
  return text.replace(/⟪M\d+⟫/g, '').match(/\d+(?:\.\d+)?%?/g)?.sort().join('|') ?? ''
}

export function reviewTranslation(source: string, draft: string, glossary: readonly GlossaryEntry[]) {
  const input = source.toLowerCase()
  const output = draft.toLowerCase()
  const terms = glossary.filter(term => term.source.trim() && input.includes(term.source.toLowerCase()))
  return {
    formulasValid: matchesFormulaPlaceholders(source, draft),
    checkNumbers: !!draft.trim() && numbers(source) !== numbers(draft),
    terms,
    missingTerms: draft.trim() ? terms.filter(term => !output.includes(term.target.toLowerCase())) : []
  }
}
