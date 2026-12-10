import type {
  CliPreset,
  DetectedLocalAiClient,
  TranslationProviderType,
  TranslationSettings
} from '../../../../shared/contracts'

export type EngineCardId =
  | 'api-deepseek'
  | 'api-openai'
  | 'api-ollama'
  | 'api-custom'
  | 'cli-codex'
  | 'cli-gemini'
  | 'cli-custom'

export interface EngineCardMeta {
  id: EngineCardId
  provider: TranslationProviderType
  name: string
  categoryLabel: string
  tagline: string
  defaultBaseUrl?: string
  defaultModel?: string
  cliPreset?: CliPreset
  supportsLiveBalance?: boolean
}

export const ENGINE_CARDS: readonly EngineCardMeta[] = [
  {
    id: 'api-deepseek',
    provider: 'openai-compatible',
    name: 'DeepSeek',
    categoryLabel: '云端 API',
    tagline: '官方接口 · 支持实时余额查询与低余额提醒',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    supportsLiveBalance: true
  },
  {
    id: 'api-openai',
    provider: 'openai-compatible',
    name: 'OpenAI',
    categoryLabel: '云端 API',
    tagline: '官方接口 · 支持问答、双栏翻译与语义向量检索',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini'
  },
  {
    id: 'api-ollama',
    provider: 'openai-compatible',
    name: 'Ollama',
    categoryLabel: '本机离线',
    tagline: '127.0.0.1:11434 本机推理 · 免密钥零外网消耗',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b'
  },
  {
    id: 'api-custom',
    provider: 'openai-compatible',
    name: '自定义 API',
    categoryLabel: '兼容端点',
    tagline: '接入任意 OpenAI 兼容网关、中转站或私有部署服务'
  },
  {
    id: 'cli-codex',
    provider: 'cli',
    name: 'Codex CLI',
    categoryLabel: '本机 CLI',
    tagline: '自动扫描本机 Codex CLI · 复用本地订阅额度',
    cliPreset: 'codex'
  },
  {
    id: 'cli-gemini',
    provider: 'cli',
    name: 'Gemini CLI',
    categoryLabel: '本机 CLI',
    tagline: '自动扫描本机 Gemini CLI · 免填密钥快捷调用',
    cliPreset: 'gemini'
  },
  {
    id: 'cli-custom',
    provider: 'cli',
    name: '自定义 CLI',
    categoryLabel: '本机程序',
    tagline: '手动指定本机命令行可执行程序与附加运行参数',
    cliPreset: 'custom'
  }
]

const ENGINE_CARD_BY_ID: Readonly<Record<EngineCardId, EngineCardMeta>> = Object.fromEntries(
  ENGINE_CARDS.map(card => [card.id, card])
) as Record<EngineCardId, EngineCardMeta>

export function getEngineCardMeta(cardId: EngineCardId): EngineCardMeta {
  return ENGINE_CARD_BY_ID[cardId]
}

/** 根据当前 provider、API 地址与 CLI 预设识别对应的引擎卡片标识。 */
export function inferEngineCardId(input: {
  provider: TranslationProviderType
  baseUrl: string
  cliPreset: CliPreset
}): EngineCardId {
  if (input.provider === 'cli') {
    if (input.cliPreset === 'codex') return 'cli-codex'
    if (input.cliPreset === 'gemini') return 'cli-gemini'
    return 'cli-custom'
  }

  const trimmed = input.baseUrl.trim()
  const lower = trimmed.toLowerCase()
  let hostname = ''
  let port = ''
  let pathname = ''
  try {
    const parsed = new URL(trimmed)
    hostname = parsed.hostname.toLowerCase()
    port = parsed.port
    pathname = parsed.pathname.toLowerCase()
  } catch {
    // Fallback to raw substring heuristics when user is typing a partial URL.
  }

  if (hostname.includes('deepseek') || pathname.startsWith('/deepseek') || lower.includes('deepseek')) {
    return 'api-deepseek'
  }
  if (hostname === 'api.openai.com' || hostname.endsWith('.openai.com')) {
    return 'api-openai'
  }
  if ((hostname === '127.0.0.1' || hostname === 'localhost') && port === '11434') {
    return 'api-ollama'
  }
  return 'api-custom'
}

export interface EngineDraftSnapshot {
  provider: TranslationProviderType
  baseUrl: string
  model: string
  cliPreset: CliPreset
  cliCommand: string
}

export interface EngineDraftPatch {
  provider: TranslationProviderType
  baseUrl?: string
  model?: string
  clearKeyRequested?: boolean
  cliPreset?: CliPreset
  cliCommand?: string
}

const PRESET_API_CARD_IDS: ReadonlySet<EngineCardId> = new Set([
  'api-deepseek',
  'api-openai',
  'api-ollama'
])

/**
 * 选择指定引擎卡片后生成草稿补丁：
 * - 若切回已保存配置对应的卡片，优先恢复已保存端点与模型（保留 mock 或自定义服务地址）
 * - 选中预设或本地 CLI 时自动填入默认地址/已就绪命令行，并保留未提交的另一侧草稿字段
 */
export function applyEngineCardSelection(
  cardId: EngineCardId,
  current: EngineDraftSnapshot,
  saved: TranslationSettings | null,
  detectedClients: readonly DetectedLocalAiClient[]
): EngineDraftPatch {
  const currentCardId = inferEngineCardId(current)
  if (cardId === currentCardId && cardId !== 'api-custom') {
    return { provider: current.provider }
  }

  if (cardId === 'api-deepseek' || cardId === 'api-openai' || cardId === 'api-ollama' || cardId === 'api-custom') {
    const savedApiCardId = saved
      ? inferEngineCardId({
          provider: 'openai-compatible',
          baseUrl: saved.openai.baseUrl,
          cliPreset: saved.cli.preset
        })
      : null

    if (cardId !== 'api-custom') {
      if (saved && cardId === savedApiCardId) {
        return {
          provider: 'openai-compatible',
          baseUrl: saved.openai.baseUrl,
          model: saved.openai.model,
          clearKeyRequested: false
        }
      }
      const meta = getEngineCardMeta(cardId)
      return {
        provider: 'openai-compatible',
        baseUrl: meta.defaultBaseUrl,
        model: meta.defaultModel,
        clearKeyRequested: cardId === 'api-ollama'
      }
    }

    if (PRESET_API_CARD_IDS.has(currentCardId) && saved && savedApiCardId === 'api-custom') {
      return {
        provider: 'openai-compatible',
        baseUrl: saved.openai.baseUrl,
        model: saved.openai.model,
        clearKeyRequested: false
      }
    }
    return {
      provider: 'openai-compatible',
      clearKeyRequested: false
    }
  }

  const findReadyCommand = (preset: Exclude<CliPreset, 'custom'>): string | undefined =>
    detectedClients.find(item => item.preset === preset && item.status === 'ready' && item.command)?.command ??
    undefined

  if (cardId === 'cli-codex') {
    return {
      provider: 'cli',
      cliPreset: 'codex',
      cliCommand:
        findReadyCommand('codex') ??
        (saved?.cli.preset === 'codex' && saved.cli.command ? saved.cli.command : 'codex')
    }
  }
  if (cardId === 'cli-gemini') {
    return {
      provider: 'cli',
      cliPreset: 'gemini',
      cliCommand:
        findReadyCommand('gemini') ??
        (saved?.cli.preset === 'gemini' && saved.cli.command ? saved.cli.command : 'gemini')
    }
  }

  return {
    provider: 'cli',
    cliPreset: 'custom',
    ...(saved?.cli.preset === 'custom' && saved.cli.command && current.cliPreset !== 'custom'
      ? { cliCommand: saved.cli.command }
      : {})
  }
}

export interface PickerCardVisuals {
  scale: number
  opacity: number
  isFocused: boolean
}

/** 根据卡片中心相对滚动视口中心的偏移计算滚轮缩放与透明度，保持视口内中心卡片处于高亮全尺寸。 */
export function computePickerCardVisuals(
  cardCenterY: number,
  viewportCenterY: number,
  viewportHeight: number
): PickerCardVisuals {
  const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 360
  const distance = Math.abs(cardCenterY - viewportCenterY)
  const norm = Math.min(1.35, distance / Math.max(180, safeHeight * 0.44))
  const clamped = Math.min(1, norm)
  return {
    scale: Number((1 - clamped * 0.095).toFixed(4)),
    opacity: Number((1 - clamped * 0.52).toFixed(4)),
    isFocused: norm < 0.24
  }
}
