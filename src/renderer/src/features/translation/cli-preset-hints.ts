import type { CliPreset } from '../../../../shared/contracts'

export interface CliPresetHints {
  commandPlaceholder: string
  modelPlaceholder: string
  extraArgsPlaceholder: string
}

const CLI_PRESET_HINTS: Record<CliPreset, CliPresetHints> = {
  codex: {
    commandPlaceholder: 'codex',
    modelPlaceholder: '例如：gpt-6.2-sol（留空使用 CLI 默认模型）',
    extraArgsPlaceholder: '例如：-c model_reasoning_effort=high 或 --profile fast'
  },
  gemini: {
    commandPlaceholder: 'gemini',
    modelPlaceholder: '例如：gemini-4-neon 或 flash（留空使用 CLI 默认模型）',
    extraArgsPlaceholder: '按空格分隔传入 Gemini CLI 参数（可选）'
  },
  custom: {
    commandPlaceholder: '自定义命令或可执行文件路径',
    modelPlaceholder: '自定义命令通常不自动传 -m，可在附加参数填写',
    extraArgsPlaceholder: '例如：--profile fast'
  }
}

/** 根据 CLI 预设返回对应的命令、模型与附加参数占位提示。 */
export function getCliPresetHints(preset: CliPreset): CliPresetHints {
  return CLI_PRESET_HINTS[preset]
}
