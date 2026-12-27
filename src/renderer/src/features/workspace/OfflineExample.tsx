import { useState } from 'react'
import { ToolDialog } from '../../components/ToolDialog'

// 原创合成教学素材，数值为演示而设，不代表真实实验或论文。
export const example = [
  ['01 · Abstract', 'We study whether a page marker helps readers resume a paper after a short interruption.',
    '我们研究页内标记能否帮助读者在短暂中断后继续阅读论文。'],
  ['02 · Method', 'In a simulated reading session, 12 readers returned to the same paragraph after consulting a second document. Each reader tried both layouts.',
    '在一次模拟阅读中，12 名读者查阅第二篇文献后返回原段落。每名读者都体验了两种布局。'],
  ['03 · Results', 'The median return time was 9 seconds without a marker and 5 seconds with a marker. These numbers are illustrative.',
    '未使用标记时，返回段落的时间中位数为 9 秒，使用标记时为 5 秒。以上数字仅供演示。'],
  ['04 · Limitations', 'This synthetic example cannot establish a real effect. Longer papers and different screen sizes require independent evaluation.',
    '本合成示例不能证明实际效果。对于更长的论文和不同屏幕尺寸，需要另行评估。']
]

export function OfflineExample({ onClose, onImport }: { onClose(): void; onImport(): void }) {
  const [active, setActive] = useState(0)
  const [dual, setDual] = useState(true)
  const [query, setQuery] = useState('')
  const [notes, setNotes] = useState<Record<number, string>>({})
  const rows = example.map((parts, index) => ({ parts, index })).filter(({ parts }) =>
    parts.join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const selected = rows.some(r => r.index === active) ? active : rows[0]?.index
  return <ToolDialog title="离线体验 · 原创合成示例" wide onClose={onClose}>
    <h3>Finding the last paragraph · 找回上一次阅读的位置</h3>
    <p>试试切换双栏、搜索「中位数」或点选段落写笔记。译文已预置，数字为合成素材，不调用模型，不入库，关闭后清除示例笔记。</p>
    <div className="pf-row">
      <button aria-pressed={!dual} onClick={() => setDual(false)}>原文</button>
      <button aria-pressed={dual} onClick={() => setDual(true)}>双栏</button>
      <input className="pf-grow" aria-label="搜索示例论文" placeholder="搜索原文或译文" value={query} onChange={e => setQuery(e.target.value)} />
    </div>
    {rows.map(({ parts: [section, source, target], index }) => <button key={index} className="pf-example"
      aria-pressed={selected === index} onClick={() => setActive(index)}>
      <small>{section}{notes[index] && ' · 已批注'}</small>
      <span className={dual ? 'pf-pair' : ''}><span>{source}</span>{dual && <span>{target}</span>}</span>
    </button>)}
    {!rows.length ? <p>无匹配段落。</p> : <textarea aria-label="示例笔记" className="pf-command-input" maxLength={1000}
      placeholder="给选中段落写一条临时笔记…" value={notes[selected] ?? ''}
      onChange={e => setNotes({ ...notes, [selected]: e.target.value })} />}
    <div className="pf-row"><button onClick={onImport}>导入自己的 PDF</button><button onClick={onClose}>结束体验</button></div>
  </ToolDialog>
}
