import { describe, expect, it } from 'vitest'
import {
  buildPendingSkillUserLabel,
  computeFirstLineCenterScrollTop,
  formatChatBubbleMetaLabel,
  shouldShowAiChatEmptyState
} from '../../src/renderer/src/features/study/ai-chat-messages'

describe('ai-chat-messages helpers', () => {
  it('builds consistent pending user labels for built-in and custom skills', () => {
    expect(buildPendingSkillUserLabel('summary-focus')).toContain('【一键技能 · FOCUS 深度总结】')
    expect(buildPendingSkillUserLabel('summary-focus', { customInstruction: '重点整理定量指标' })).toBe(
      '【一键技能 · FOCUS 深度总结】重点整理定量指标'
    )
    expect(buildPendingSkillUserLabel('ppt-deck')).toContain('【一键技能 · 生成 PPT】')
    expect(buildPendingSkillUserLabel('peer-review')).toContain('【一键技能 · 审稿批判】')
    expect(buildPendingSkillUserLabel('related-papers')).toContain('【一键技能 · 搜相关文献】')
    expect(buildPendingSkillUserLabel('compare-matrix')).toContain('【一键技能 · 多篇对比】')
    expect(
      buildPendingSkillUserLabel('custom', {
        customSkillName: '实验核对',
        customPrompt: '逐条提取数据集规模与超参数设置。'
      })
    ).toBe('【自定义技能 · 实验核对】逐条提取数据集规模与超参数设置。')
  })

  it('hides empty-state guide whenever any user message or active turn exists', () => {
    expect(
      shouldShowAiChatEmptyState({
        messageCount: 0,
        hasPendingUserMessage: false,
        failedTurnCount: 0,
        sending: false,
        runningSkill: null
      })
    ).toBe(true)

    expect(
      shouldShowAiChatEmptyState({
        messageCount: 0,
        hasPendingUserMessage: true,
        failedTurnCount: 0,
        sending: true,
        runningSkill: null
      })
    ).toBe(false)

    expect(
      shouldShowAiChatEmptyState({
        messageCount: 0,
        hasPendingUserMessage: false,
        failedTurnCount: 1,
        sending: false,
        runningSkill: null
      })
    ).toBe(false)

    expect(
      shouldShowAiChatEmptyState({
        messageCount: 2,
        hasPendingUserMessage: false,
        failedTurnCount: 0,
        sending: false,
        runningSkill: null
      })
    ).toBe(false)
  })

  it('computes clamped scrollTop to vertically center the first line of an AI reply', () => {
    // 理想目标应将首行中点 (500 + 20/2 = 510) 对齐容器中点 (100 + 400/2 = 300)
    expect(
      computeFirstLineCenterScrollTop({
        containerTop: 100,
        containerHeight: 400,
        scrollTop: 200,
        scrollHeight: 1200,
        firstLineTop: 500,
        firstLineHeight: 20
      })
    ).toBe(410)

    // 首行已位于视口上半区且容器在顶部时，向下钳制为 0
    expect(
      computeFirstLineCenterScrollTop({
        containerTop: 100,
        containerHeight: 400,
        scrollTop: 0,
        scrollHeight: 900,
        firstLineTop: 140,
        firstLineHeight: 20
      })
    ).toBe(0)

    // 接近底部时不得超过最大可滚动偏移 (scrollHeight - containerHeight)
    expect(
      computeFirstLineCenterScrollTop({
        containerTop: 100,
        containerHeight: 400,
        scrollTop: 450,
        scrollHeight: 900,
        firstLineTop: 540,
        firstLineHeight: 20
      })
    ).toBe(500)
  })

  it('always preserves the user identity prefix in chat bubble metadata', () => {
    expect(formatChatBubbleMetaLabel('user')).toBe('我')
    expect(formatChatBubbleMetaLabel('user', '当前文献（P.2）')).toBe('我 · 当前文献（P.2）')
    expect(formatChatBubbleMetaLabel('user', undefined, '发送中…')).toBe('我 · 发送中…')
    expect(formatChatBubbleMetaLabel('assistant', '当前文献（P.2）')).toBe('当前文献（P.2）')
    expect(formatChatBubbleMetaLabel('assistant')).toBe('AI 回复')
  })
})
