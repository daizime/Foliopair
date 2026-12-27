import { test, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OfflineExample } from '../../src/renderer/src/features/workspace/OfflineExample'
import { CommandPalette } from '../../src/renderer/src/features/workspace/CommandPalette'
import { matchesCollection, parseCollections } from '../../src/renderer/src/features/library/smart-collections'
import { reviewTranslation } from '../../src/renderer/src/features/translation/review'
import { loadStoredShortcuts, mergeShortcuts } from '../../src/renderer/src/features/study/shortcuts'

test('合成文献随标签、进度和批注条件进入智能集合，拒绝损坏规则', () => {
  const doc = { id: '1', originalFilename: 'synthetic.pdf', displayTitle: '合成论文', starred: true,
    pageCount: 5, tags: ['Draft'], readingStatus: 'reading' as const, byteSize: 100, importedAt: new Date().toISOString(), folderId: null }
  const stats = { id: '1', translatedPages: 2, annotations: 1 }
  const rule = { status: 'reading' as const, tag: 'draft', starred: true, recent: true, notes: true, translation: 'partial' as const }
  expect(matchesCollection(doc, stats, rule, Date.now())).toBe(true)
  expect(matchesCollection(doc, { ...stats, translatedPages: 5 }, rule, Date.now())).toBe(false)
  expect(matchesCollection(doc, stats, rule, Date.now() + 8 * 86400000)).toBe(false)
  expect(matchesCollection({ ...doc, isTemporary: true }, stats, {}, Date.now())).toBe(false)
  expect(parseCollections('[null,{"name":"x","rule":{"tag":[]}}]')).toEqual([])
  expect(parseCollections(JSON.stringify([{ name: '草稿', rule }]))).toEqual([{ name: '草稿', rule }])
})

test('校对区分公式硬约束与数字、专业词库软提示', () => {
  const terms = [{ source: 'anode', target: '阳极' }]
  const result = reviewTranslation('Anode 12.5% ⟪M1⟫', '电极 12.5 ⟪M1⟫', terms)
  expect(result).toMatchObject({ formulasValid: true, checkNumbers: true, missingTerms: terms })
  expect(reviewTranslation('Anode 12.5% ⟪M1⟫', '阳极 12.5%', terms)).toMatchObject({
    formulasValid: false, checkNumbers: false, missingTerms: []
  })
})

test('旧版 Ctrl+K 绑定保留，命令面板另选空闲快捷键', () => {
  const merged = mergeShortcuts(loadStoredShortcuts({ getItem: () => '{"toggleTheme":"Ctrl+k"}' }))
  expect(merged.toggleTheme).toBe('Ctrl+k')
  expect(merged.commands).toBe('Ctrl+Shift+k')
})

test('离线示例与命令可无 IPC 渲染，合成摘要和双栏译文完整', () => {
  const close = () => {}
  const sample = renderToStaticMarkup(createElement(OfflineExample, { onImport: close, onClose: close }))
  expect(sample).toContain('原创合成')
  expect(sample).toContain('median return time')
  expect(sample).toContain('时间中位数')
  const commands = renderToStaticMarkup(createElement(CommandPalette, {
    actions: [{ title: '校对', detail: '合成命令', run: close }], recent: [], onOpen: close, onHit: close, onClose: close
  }))
  expect(commands).toContain('合成命令')
})
