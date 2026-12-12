import type { AiResearchSkillId } from '../../../../shared/contracts'

export interface PendingUserChatMessage {
  id: string
  sessionKey: string
  content: string
  quoteText?: string
}

export type FailedUserChatRetryAction =
  | {
      kind: 'chat'
      question: string
      quoteText?: string
    }
  | {
      kind: 'skill'
      skill: AiResearchSkillId
      customSkillName?: string
      customPrompt?: string
      customInstructionOverride?: string
    }

export interface FailedUserChatTurn {
  id: string
  sessionKey: string
  content: string
  quoteText?: string
  status: 'cancelled' | 'error'
  errorMessage: string
  retryAction: FailedUserChatRetryAction
}

/**
 * 构建触发科研技能时立即在前端展示的用户消息文本，与主进程持久化的 userLabel 保持一致。
 */
export function buildPendingSkillUserLabel(
  skill: AiResearchSkillId,
  options?: {
    customSkillName?: string
    customPrompt?: string
    customInstruction?: string
  }
): string {
  const custom = options?.customInstruction?.trim()
  if (skill === 'custom') {
    const labelName = options?.customSkillName?.trim() || '自定义科研技能'
    const tpl = options?.customPrompt?.trim() || '请对所附文献材料进行结构化分析。'
    return custom
      ? `【自定义技能 · ${labelName}】${custom}`
      : `【自定义技能 · ${labelName}】${tpl.slice(0, 80)}${tpl.length > 80 ? '…' : ''}`
  }
  if (skill === 'summary-focus') {
    return custom
      ? `【一键技能 · FOCUS 深度总结】${custom}`
      : '【一键技能 · FOCUS 深度总结】请基于当前文献生成保留具体指标与方法细节的结构化精读总结。'
  }
  if (skill === 'ppt-deck') {
    return custom
      ? `【一键技能 · 生成 PPT】${custom}`
      : '【一键技能 · 生成 PPT】请为当前文献生成结构化组会/学术汇报 PPT（含版式布局与每页演讲备注）。'
  }
  if (skill === 'peer-review') {
    return custom
      ? `【一键技能 · 审稿批判】${custom}`
      : '【一键技能 · 审稿批判】请以顶会/顶刊审稿人视角拆解该论文的优点、潜在漏洞与复现风险。'
  }
  if (skill === 'related-papers') {
    return custom
      ? `【一键技能 · 搜相关文献】${custom}`
      : '【一键技能 · 搜相关文献】请结合当前文献内容推荐最值得延伸阅读的相关论文，并说明推荐理由。'
  }
  return custom
    ? `【一键技能 · 多篇对比】${custom}`
    : '【一键技能 · 多篇对比】请生成同屏多篇文献的研究问题、方法、数据指标与优劣对比表。'
}

/**
 * 仅在没有任何历史消息、进行中用户消息、失败/中断消息及进行中请求时才展示空态引导。
 */
export function shouldShowAiChatEmptyState(params: {
  messageCount: number
  hasPendingUserMessage: boolean
  failedTurnCount: number
  sending: boolean
  runningSkill: AiResearchSkillId | null
}): boolean {
  return (
    params.messageCount === 0 &&
    !params.hasPendingUserMessage &&
    params.failedTurnCount === 0 &&
    !params.sending &&
    !params.runningSkill
  )
}

/**
 * 计算将 AI 回复首行垂直居中到消息列表视口中心所需的目标 scrollTop，并钳制到可滚动范围。
 */
export function computeFirstLineCenterScrollTop(metrics: {
  containerTop: number
  containerHeight: number
  scrollTop: number
  scrollHeight: number
  firstLineTop: number
  firstLineHeight: number
}): number {
  const { containerTop, containerHeight, scrollTop, scrollHeight, firstLineTop, firstLineHeight } = metrics
  if (
    !Number.isFinite(containerTop) ||
    !Number.isFinite(containerHeight) ||
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(firstLineTop) ||
    !Number.isFinite(firstLineHeight) ||
    containerHeight <= 0
  ) {
    return Number.isFinite(scrollTop) ? scrollTop : 0
  }
  const maxScrollTop = Math.max(0, scrollHeight - containerHeight)
  const firstLineMidY = firstLineTop + firstLineHeight / 2
  const containerMidY = containerTop + containerHeight / 2
  const desired = scrollTop + (firstLineMidY - containerMidY)
  return Math.max(0, Math.min(maxScrollTop, desired))
}

/**
 * 格式化对话气泡底部标识，确保用户侧始终明确带出「我」归属，不被仅有的上下文摘要替代。
 */
export function formatChatBubbleMetaLabel(
  role: 'user' | 'assistant',
  contextSummary?: string,
  statusSuffix?: string
): string {
  const summary = contextSummary?.trim() || ''
  const status = statusSuffix?.trim() || ''
  if (role === 'user') {
    const parts = ['我']
    if (summary) parts.push(summary)
    if (status) parts.push(status)
    return parts.join(' · ')
  }
  if (summary && status) return `${summary} · ${status}`
  return summary || status || 'AI 回复'
}
