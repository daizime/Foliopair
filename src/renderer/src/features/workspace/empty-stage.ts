export interface EmptyStageEncouragement {
  id: string
  headline: string
  subline: string
}

export const EMPTY_STAGE_ENCOURAGEMENTS: readonly EmptyStageEncouragement[] = [
  {
    id: 'foundation',
    headline: '每一篇论文的深读，都在为你的研究搭起稳固基石',
    subline: '不必急于一口气读完，先从最有启发的一段摘要、关键假设或核心图表开始吧。'
  },
  {
    id: 'insight',
    headline: '真正的洞见，往往诞生在慢下来逐句推敲的时刻',
    subline: '带着一个具体问题走进原文，实验结论背后的脉络会比想象中更早清晰。'
  },
  {
    id: 'clarity',
    headline: '跨过最晦涩的那一节，整篇工作的逻辑就会豁然开朗',
    subline: '遇到公式与术语时，对照原文与译文细看、随手标注疑问，思路会沉静而清晰。'
  },
  {
    id: 'notes',
    headline: '所有扎实的研究工作，都始于耐心读懂前人的思路',
    subline: '记下一条简短批注，今天读过的一页文献会在日后的写作与推导中连成体系。'
  },
  {
    id: 'pace',
    headline: '换个视角再读一页，灵感常常在不经意间悄然出现',
    subline: '无论是继续精读手头的论文，还是翻开一篇全新的工作，这里都随时准备好了。'
  }
]

/** 根据访问序号安全取出一句空白阅读区鼓励语。 */
export function pickEmptyStageEncouragement(index: number): EmptyStageEncouragement {
  const count = EMPTY_STAGE_ENCOURAGEMENTS.length
  const safeIndex = Number.isFinite(index) ? ((Math.trunc(index) % count) + count) % count : 0
  return EMPTY_STAGE_ENCOURAGEMENTS[safeIndex]
}
