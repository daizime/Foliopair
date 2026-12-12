import { describe, expect, test } from 'vitest'
import type { DetectedLocalAiClient, TranslationSettings } from '../../src/shared/contracts'
import {
  ENGINE_CARDS,
  applyEngineCardSelection,
  computePickerCardVisuals,
  getEngineCardMeta,
  inferEngineCardId
} from '../../src/renderer/src/features/translation/engine-cards'

const SAVED_DEEPSEEK_MOCK: TranslationSettings = {
  provider: 'openai-compatible',
  targetLanguage: 'zh-CN',
  glossary: [],
  openai: {
    baseUrl: 'http://127.0.0.1:43210/deepseek/v1',
    model: 'deepseek-chat',
    embeddingModel: '',
    hasApiKey: true,
    apiKeyPreview: 'sk-d***9999'
  },
  cli: {
    preset: 'codex',
    command: 'codex',
    model: '',
    extraArgs: [],
    timeoutSec: 120
  }
}

const DETECTED_CLIENTS: DetectedLocalAiClient[] = [
  {
    preset: 'codex',
    name: 'OpenAI Codex',
    status: 'ready',
    command: 'C:\\Tools\\codex.cmd',
    source: 'PATH',
    version: '1.0.0',
    hint: '已找到 CLI'
  },
  {
    preset: 'gemini',
    name: 'Gemini CLI',
    status: 'not-found',
    command: null,
    source: null,
    version: null,
    hint: '未检测到'
  }
]

describe('engine-cards catalog, inference & picker math', () => {
  test('catalog contains all 7 supported real engines without legacy claude CLI entry', () => {
    const ids = ENGINE_CARDS.map(item => item.id)
    expect(ids).toEqual([
      'api-deepseek',
      'api-openai',
      'api-ollama',
      'api-custom',
      'cli-codex',
      'cli-gemini',
      'cli-custom'
    ])
    expect(new Set(ids).size).toBe(7)
    expect(getEngineCardMeta('api-deepseek').supportsLiveBalance).toBe(true)
    expect(ENGINE_CARDS.some(item => item.name.toLowerCase().includes('claude'))).toBe(false)
  })

  test('inferEngineCardId classifies official URLs, /deepseek mock paths, Ollama ports, custom endpoints, and CLIs', () => {
    expect(
      inferEngineCardId({
        provider: 'openai-compatible',
        baseUrl: 'https://api.deepseek.com/v1',
        cliPreset: 'codex'
      })
    ).toBe('api-deepseek')
    expect(
      inferEngineCardId({
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:43210/deepseek/v1',
        cliPreset: 'codex'
      })
    ).toBe('api-deepseek')
    expect(
      inferEngineCardId({
        provider: 'openai-compatible',
        baseUrl: 'https://api.openai.com/v1',
        cliPreset: 'codex'
      })
    ).toBe('api-openai')
    expect(
      inferEngineCardId({
        provider: 'openai-compatible',
        baseUrl: 'http://localhost:11434/v1',
        cliPreset: 'codex'
      })
    ).toBe('api-ollama')
    expect(
      inferEngineCardId({
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:54321/v1',
        cliPreset: 'codex'
      })
    ).toBe('api-custom')
    expect(
      inferEngineCardId({
        provider: 'cli',
        baseUrl: 'https://api.deepseek.com/v1',
        cliPreset: 'gemini'
      })
    ).toBe('cli-gemini')
  })

  test('applyEngineCardSelection preserves saved mock URL across round-trips and fills detected CLI / Ollama presets', () => {
    const toCodex = applyEngineCardSelection(
      'cli-codex',
      {
        provider: 'openai-compatible',
        baseUrl: SAVED_DEEPSEEK_MOCK.openai.baseUrl,
        model: SAVED_DEEPSEEK_MOCK.openai.model,
        cliPreset: 'codex',
        cliCommand: 'codex'
      },
      SAVED_DEEPSEEK_MOCK,
      DETECTED_CLIENTS
    )
    expect(toCodex).toEqual({
      provider: 'cli',
      cliPreset: 'codex',
      cliCommand: 'C:\\Tools\\codex.cmd'
    })

    const backToDeepSeek = applyEngineCardSelection(
      'api-deepseek',
      {
        provider: 'cli',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        cliPreset: 'codex',
        cliCommand: 'C:\\Tools\\codex.cmd'
      },
      SAVED_DEEPSEEK_MOCK,
      DETECTED_CLIENTS
    )
    expect(backToDeepSeek).toEqual({
      provider: 'openai-compatible',
      baseUrl: SAVED_DEEPSEEK_MOCK.openai.baseUrl,
      model: SAVED_DEEPSEEK_MOCK.openai.model,
      clearKeyRequested: false
    })

    const toOllama = applyEngineCardSelection(
      'api-ollama',
      {
        provider: 'openai-compatible',
        baseUrl: SAVED_DEEPSEEK_MOCK.openai.baseUrl,
        model: SAVED_DEEPSEEK_MOCK.openai.model,
        cliPreset: 'codex',
        cliCommand: 'codex'
      },
      SAVED_DEEPSEEK_MOCK,
      DETECTED_CLIENTS
    )
    expect(toOllama).toEqual({
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
      clearKeyRequested: true
    })

    const toGeminiFallback = applyEngineCardSelection(
      'cli-gemini',
      {
        provider: 'openai-compatible',
        baseUrl: SAVED_DEEPSEEK_MOCK.openai.baseUrl,
        model: SAVED_DEEPSEEK_MOCK.openai.model,
        cliPreset: 'codex',
        cliCommand: 'codex'
      },
      SAVED_DEEPSEEK_MOCK,
      DETECTED_CLIENTS
    )
    expect(toGeminiFallback).toEqual({
      provider: 'cli',
      cliPreset: 'gemini',
      cliCommand: 'gemini'
    })
  })

  test('computePickerCardVisuals peaks at viewport center and scales/dims symmetrically outward', () => {
    const center = computePickerCardVisuals(220, 220, 420)
    const near = computePickerCardVisuals(310, 220, 420)
    const far = computePickerCardVisuals(430, 220, 420)

    expect(center).toEqual({ scale: 1, opacity: 1, isFocused: true })
    expect(near.isFocused).toBe(false)
    expect(near.scale).toBeLessThan(center.scale)
    expect(far.scale).toBeLessThan(near.scale)
    expect(far.opacity).toBeLessThan(near.opacity)
    expect(far.scale).toBeGreaterThanOrEqual(0.905)
    expect(far.opacity).toBeGreaterThanOrEqual(0.48)
  })
})
