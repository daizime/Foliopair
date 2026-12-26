import { CHANNELS } from '../../shared/contracts'
import {
  cancelQuickTranslateArgsSchema,
  noArgsSchema,
  quickTranslateArgsSchema,
  saveQuickTranslateSettingsArgsSchema
} from '../../shared/schemas'
import type { QuickTranslateService } from '../services/quick-translate-service'
import type { RegisterHandler } from './types'

export function registerQuickTranslate(
  handle: RegisterHandler,
  quickTranslate?: QuickTranslateService
): void {
  if (!quickTranslate) return

  handle(CHANNELS.getQuickTranslateSettings, (_window, args) => {
    noArgsSchema.parse(args)
    return quickTranslate.getSettings()
  })

  handle(CHANNELS.saveQuickTranslateSettings, (_window, args) => {
    const [input] = saveQuickTranslateSettingsArgsSchema.parse(args)
    return quickTranslate.saveSettings(input)
  })

  handle(CHANNELS.quickTranslate, async (_window, args) => {
    const [input] = quickTranslateArgsSchema.parse(args)
    return quickTranslate.lookup(input)
  })

  handle(CHANNELS.cancelQuickTranslate, (_window, args) => {
    const [requestId] = cancelQuickTranslateArgsSchema.parse(args)
    quickTranslate.cancel(requestId)
  })
}
