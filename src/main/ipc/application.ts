import { ClipboardItem, clipboard, nativeImage, shell } from 'electron'
import { CHANNELS } from '../../shared/contracts'
import {
  copyImageDataUrlArgsSchema,
  copyTextArgsSchema,
  noArgsSchema,
  saveResearchProfileArgsSchema,
  setWindowThemeArgsSchema
} from '../../shared/schemas'
import type { LibraryDatabase } from '../services/database'
import { readResearchProfile, saveResearchProfile } from '../services/research-profile'
import { WINDOW_THEME_SETTING_KEY, applyWindowThemeChrome } from '../window'
import type { RegisterHandler, ApplicationActions } from './types'

export function registerApplication(
  handle: RegisterHandler,
  database: LibraryDatabase,
  application?: ApplicationActions
): void {
  if (application) {
    handle(CHANNELS.getApplicationStorage, (_window, args) => {
      noArgsSchema.parse(args)
      return application.storage
    })
    handle(CHANNELS.openApplicationStorage, async (_window, args) => {
      noArgsSchema.parse(args)
      const error = await shell.openPath(application.storage.directory)
      if (error) throw new Error('无法打开数据目录。')
    })
    handle(CHANNELS.moveApplicationStorage, (window, args) => {
      noArgsSchema.parse(args)
      return application.moveStorage(window)
    })
    handle(CHANNELS.confirmLibraryLoaded, (_window, args) => {
      noArgsSchema.parse(args)
      return application.confirmLibraryLoaded()
    })
    handle(CHANNELS.checkApplicationUpdate, (_window, args) => {
      noArgsSchema.parse(args)
      return application.checkUpdate()
    })
    handle(CHANNELS.applyApplicationUpdate, (_window, args) => {
      noArgsSchema.parse(args)
      return application.applyUpdate()
    })
  }
  handle(CHANNELS.consumePendingProtocolOpen, (_window, args) => {
    noArgsSchema.parse(args)
    return application?.consumePendingProtocolOpen?.() ?? null
  })

  handle(CHANNELS.copyText, async (_window, args) => {
    const [text] = copyTextArgsSchema.parse(args)
    await clipboard.writeText(text)
  })

  handle(CHANNELS.copyImageDataUrl, async (_window, args) => {
    const [dataUrl] = copyImageDataUrlArgsSchema.parse(args)
    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) {
      throw new Error('图片数据无效，无法复制到剪贴板。')
    }
    const pngBytes = new Uint8Array(image.toPNG())
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([pngBytes], { type: 'image/png' }) })])
  })

  handle(CHANNELS.getResearchProfile, (_window, args) => {
    noArgsSchema.parse(args)
    return readResearchProfile(database)
  })

  handle(CHANNELS.saveResearchProfile, (_window, args) => {
    const [input] = saveResearchProfileArgsSchema.parse(args)
    return saveResearchProfile(database, input)
  })

  handle(CHANNELS.setWindowTheme, (window, args) => {
    const [theme] = setWindowThemeArgsSchema.parse(args)
    database.setSetting(WINDOW_THEME_SETTING_KEY, theme)
    applyWindowThemeChrome(window, theme)
  })
}
