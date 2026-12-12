import type { ExplainSelectionInput, GlossaryEntry, TranslationBlockInput } from '../../../shared/contracts'

const BATCH_MAX_CHARS = 3800
const BATCH_MAX_ITEMS = 10

export function languageLabel(code: string): string {
  const lower = code.trim().toLowerCase()
  if (lower === 'zh-cn' || lower === 'zh' || lower === 'zh-hans') return '简体中文'
  if (lower === 'zh-tw' || lower === 'zh-hant') return '繁體中文'
  if (lower === 'en' || lower.startsWith('en-')) return 'English'
  if (lower === 'ja') return '日本語'
  return code
}

export interface AcademicPromptContext {
  documentSummary?: string
  sectionHeading?: string
  previousPageTail?: readonly string[]
  precedingPairs?: ReadonlyArray<{ sourceText: string; translatedText?: string }>
}

export function sanitizePromptSnippet(raw: string, maxChars: number): string {
  let clean = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    clean += code < 32 || code === 127 ? ' ' : raw[i]
  }
  const normalized = clean.replace(/\s+/g, ' ').trim()
  if (!normalized || normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`
}

function buildReadOnlyContextLines(promptContext?: AcademicPromptContext): string[] {
  if (!promptContext) return []
  const items: string[] = []
  const docSummary = sanitizePromptSnippet(promptContext.documentSummary ?? '', 500)
  const secHeading = sanitizePromptSnippet(promptContext.sectionHeading ?? '', 180)
  const prevTail = (promptContext.previousPageTail ?? [])
    .map(t => sanitizePromptSnippet(t, 180))
    .filter(Boolean)
  const pairs = (promptContext.precedingPairs ?? [])
    .map(p => ({
      sourceText: sanitizePromptSnippet(p.sourceText, 240),
      translatedText: p.translatedText ? sanitizePromptSnippet(p.translatedText, 240) : ''
    }))
    .filter(p => p.sourceText.length > 0)
    .slice(-3)

  if (docSummary) items.push(`- 论文背景：${docSummary}`)
  if (secHeading) items.push(`- 当前章节：${secHeading}`)
  if (prevTail.length > 0 && pairs.length < 2) {
    const joinedTail = sanitizePromptSnippet(prevTail.slice(-2).join(' '), 360)
    if (joinedTail) items.push(`- 上页结尾参考译文：${joinedTail}`)
  }
  if (pairs.length > 0) {
    let budget = 900
    const pairLines: string[] = []
    for (let i = pairs.length - 1; i >= 0; i -= 1) {
      const pair = pairs[i]
      const formatted = pair.translatedText
        ? `- 前文：${pair.sourceText} => 译文：${pair.translatedText}`
        : `- 前文（原文）：${pair.sourceText}`
      if (pairLines.length > 0 && formatted.length > budget) break
      pairLines.unshift(formatted.length > budget ? `${formatted.slice(0, budget - 1)}…` : formatted)
      budget -= formatted.length
    }
    items.push(...pairLines)
  }

  if (items.length === 0) return []
  return [
    '上下文参考（只读，用于理解代词指代、主题语境并保持术语译法前后一致；严禁翻译此区内容或将其输出到 translations 数组中）：',
    ...items
  ]
}

export function buildAcademicPrompt(
  targetLanguage: string,
  blocks: readonly TranslationBlockInput[],
  glossary: readonly GlossaryEntry[] = [],
  researchContext = '',
  promptContext?: AcademicPromptContext
): string {
  const targetName = languageLabel(targetLanguage)
  const payload = blocks.map(b => ({ id: b.blockId, kind: b.kind, text: b.sourceText }))
  const cleanContext = researchContext.trim()
  const contextLines = cleanContext
    ? [
        `读者科研背景（仅在当前论文与该学科相关时作为术语风格参考；若当前论文属于其他学科，请完全以论文本身学科规范为准）：${cleanContext}`
      ]
    : []
  const glossaryLines =
    glossary.length > 0
      ? [
          '参考术语表（当下列术语在当前论文语境下学科与词义一致时，请优先采用此统一译法；若当前论文属于其他学科或该词在上下文中有不同专指含义，请按论文本身语境准确翻译，切勿生搬硬套）：',
          ...glossary.slice(0, 200).map(item => `- ${item.source} => ${item.target}`)
        ]
      : []
  const readOnlyContextLines = buildReadOnlyContextLines(promptContext)
  return [
    `你是一位学术论文翻译助手。请将输入 JSON 数组中的英文论文文本准确翻译为${targetName}。`,
    '翻译要求：',
    '1. 忠实严谨、绝不遗漏输入中的任何词句、编号、注脚或限定语，也不擅自扩写或删改。',
    '2. 完整保留公式与符号原貌：若原文包含 ⟪M1⟫、⟪M2⟫ 等行内公式占位符，必须在译文对应语序位置原样保留每一个占位符，严禁删除、合并或改写编号；其余未替换为占位符的所有行内公式、数学符号、变量记号、希腊字母（如 α、δ、Θ）、上下标、运算符、复杂度记号（如 O(n log n)）、计量单位与硬件规格（如 μs、GB/s、$/TB、4 KB、4×）、参考文献编号（如 [1]、(Smith et al., 2025)）及图表/章节编号（如 Fig. 1、Table 2、Sect. 4）必须直接保留原文写法，切勿汉化符号、展开单位或改写为 $...$ / LaTeX 代码。',
    '3. 保留专有英文名词不译：除非参考术语表另有指定，系统/模型/算法/协议/数据集/软件/实验方法专名（如 Transformer、ResNet、CRISPR）、技术缩写与标准规范（如 DRAM、RDMA、MRI、PCR、SQL、API）、作者与机构名、会议期刊名（如 ACM、IEEE、Nature）、代码标识符以及 URL/DOI/邮箱一律保留英文原文，禁止意译或音译。',
    '4. 尽量保持与原文块一致的自然句数量与句末标点边界，不随意合句或拆句，并结合上下文保持术语译法与指代一致，便于逐句对照高亮。',
    '5. 紧凑单段纯文本排版：每个译文块仅输出单段连续纯文本，禁止在块内插入多余换行符、空行或 Markdown 标记（如 **粗体**、`代码`、# 标题）。',
    '6. 仅返回严格合法的 JSON 对象，格式为 {"translations":[{"id":"原id","text":"译文"}]}，确保输入中的每个 id 都有对应译文，禁止附加解释或无关文字。',
    ...contextLines,
    ...glossaryLines,
    ...readOnlyContextLines,
    '',
    JSON.stringify(payload)
  ].join('\n')
}

export function buildExplainPrompt(
  input: Pick<ExplainSelectionInput, 'selectedText' | 'contextText' | 'mode' | 'pageNumber'>,
  targetLanguage: string,
  glossary: readonly GlossaryEntry[] = [],
  researchContext = '',
  ragOptions?: { evidenceBlock?: string; citationPrompt?: string }
): string {
  const targetName = languageLabel(targetLanguage)
  const cleanContext = researchContext.trim()
  const profileBlock = cleanContext
    ? `\n读者科研背景（仅在当前论文与该学科相关时参考；若论文属于其他领域请以论文本身语境为准）：${cleanContext}`
    : ''
  const glossaryBlock =
    glossary.length > 0
      ? `\n参考术语表（仅在当前论文语境与学科词义一致时参考，切勿跨学科生搬硬套）：\n${glossary
          .slice(0, 80)
          .map(item => `- ${item.source} => ${item.target}`)
          .join('\n')}`
      : ''
  const contextBlock = input.contextText?.trim() ? `\n所在段落上下文（第 ${input.pageNumber} 页）：\n${input.contextText.trim()}` : ''
  const ragBlock = ragOptions?.evidenceBlock?.trim()
    ? `\n已检索的可核验原文证据片段：\n${ragOptions.evidenceBlock.trim()}`
    : ''
  const ragHint = ragOptions?.citationPrompt?.trim() ? `\n${ragOptions.citationPrompt.trim()}` : ''

  if (input.mode === 'formula') {
    return [
      `你是一位科研论文精读助手。除非用户明确指定其他语言，请全程使用${targetName}清晰解析下面选中的论文公式或符号表达式：`,
      '1. 先一句话说明该式在整个论证/推导中的核心物理或数学含义；',
      '2. 逐项解释关键变量、上下标与运算符（专有名词与符号保持原貌，勿擅自改名或汉化）；',
      '3. 若上下文足以判断输入输出或复杂度结论，请简要补充说明。直接引用原文时请用双引号括住译文并紧跟 [R#]，参考推导上下文请在句尾标注 [R#]。',
      ragHint,
      profileBlock,
      glossaryBlock,
      `\n目标公式/表达式：\n${input.selectedText.trim()}`,
      contextBlock,
      ragBlock
    ]
      .filter(Boolean)
      .join('\n')
  }

  if (input.mode === 'translate') {
    return [
      `你是一位学术论文翻译助手。请将下方选中片段准确译为${targetName}。`,
      '要求：保留全部行内公式、数学符号、变量、希腊字母、计量单位（如 μs、GB/s）与引用编号；除参考术语表明确指定外，系统/模型/算法/协议/数据集/技术缩写（如 DRAM、NVMe、RDMA、OLTP）、人名机构及代码标识符等英文专有名词一律保留英文原文不译。直接输出译文。',
      profileBlock,
      glossaryBlock,
      `\n选中片段：\n${input.selectedText.trim()}`,
      contextBlock
    ]
      .filter(Boolean)
      .join('\n')
  }

  return [
    `你是一位科研论文精读助手。除非用户明确指定其他语言，请全程使用${targetName}对下方选中的论文片段做精要解读（自动判断正文或公式）：`,
    '1. 若选中内容包含数学公式、符号表达式或变量记号，先一句话概括其在论证/推导中的核心物理或数学含义，再逐项拆解关键变量、上下标与运算符（保持原符号写法，勿擅自改名）；',
    '2. 若为常规学术正文，先给出准确通顺的核心意思，再点明涉及的技术方法、因果逻辑或关键术语含义；专有名词、系统/模型/算法/协议名、技术缩写与变量符号保留原文写法，其余正文及引述原文内容一律使用目标语言；',
    '3. 控制在 3–5 句或简洁要点内，方便读者记入笔记；直接引用原文原句时请用双引号括住译文并紧跟 [R#]（如“第一个等待者”[R1]），参考原文段落归纳/推理时请在分句末尾添加 [R#]。',
    ragHint,
    profileBlock,
    glossaryBlock,
    `\n选中文本：\n${input.selectedText.trim()}`,
    contextBlock,
    ragBlock
  ]
    .filter(Boolean)
    .join('\n')
}

export function chunkTranslationBlocks(blocks: readonly TranslationBlockInput[]): TranslationBlockInput[][] {
  const batches: TranslationBlockInput[][] = []
  let current: TranslationBlockInput[] = []
  let currentChars = 0

  for (const block of blocks) {
    const len = block.sourceText.length
    if (current.length > 0 && (current.length >= BATCH_MAX_ITEMS || currentChars + len > BATCH_MAX_CHARS)) {
      batches.push(current)
      current = []
      currentChars = 0
    }
    current.push(block)
    currentChars += len
  }
  if (current.length > 0) batches.push(current)
  return batches
}
