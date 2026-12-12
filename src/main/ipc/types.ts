import type { BrowserWindow } from 'electron'
import {
  type CHANNELS,
  type ApplicationStorage,
  type ApplicationUpdateStatus,
  type EmbeddedWebTabState,
  type NavigateWebTabInput,
  type OpenWebFetchWindowInput,
  type OpenWebFetchWindowResult,
  type OpenWebPdfInput,
  type OpenWebPdfResult,
  type OpenWebTabInput,
  type ProtocolOpenUrlEvent,
  type SaveWebPdfSettingsInput,
  type SetWebTabBoundsInput,
  type WebPdfSettings
} from '../../shared/contracts'

export interface ApplicationActions {
  storage: ApplicationStorage
  moveStorage(window: BrowserWindow): Promise<boolean>
  confirmLibraryLoaded(): string | null
  checkUpdate(): Promise<ApplicationUpdateStatus>
  applyUpdate(): Promise<'installing' | 'opened'>
  consumePendingProtocolOpen?(): ProtocolOpenUrlEvent | null
}

export interface WebPdfActions {
  openFromUrl(input: OpenWebPdfInput, signal: AbortSignal): Promise<OpenWebPdfResult>
  openFetchWindow(input: OpenWebFetchWindowInput): Promise<OpenWebFetchWindowResult>
  openWebTab(input: OpenWebTabInput): Promise<EmbeddedWebTabState>
  setWebTabBounds(input: SetWebTabBoundsInput): void
  navigateWebTab(input: NavigateWebTabInput): void
  closeWebTab(tabId: string): Promise<void>
  closeAllWebTabs(): Promise<void>
  getSettings(): WebPdfSettings
  saveSettings(input: SaveWebPdfSettingsInput): Promise<WebPdfSettings>
  clearPersistedSession(): Promise<void>
}

export type RegisterHandler = (
  channel: (typeof CHANNELS)[keyof typeof CHANNELS],
  run: (window: BrowserWindow, args: unknown[]) => unknown
) => void
