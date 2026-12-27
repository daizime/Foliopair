import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { beforeEach, expect, test, vi } from 'vitest'
import { OfflineDictionary } from '../../src/main/services/offline-dictionary'

vi.mock('node:zlib', { spy: true })
beforeEach(() => { vi.mocked(gunzipSync).mockClear() })

test('内置词典启动只取统计，首次有效查询才解压一次，解析统计与启动一致', () => {
  const dictionary = new OfflineDictionary()
  const stats = dictionary.getStats()
  expect(stats).toEqual({ entryCount: 80030, inflectionCount: 52282 })
  expect(dictionary.getStats()).toEqual(stats)
  expect(dictionary.lookup('...')).toBeNull()
  expect(gunzipSync).not.toHaveBeenCalled()
  expect(dictionary.lookup('science')?.rawTranslation).toContain('科学')
  expect(dictionary.lookup('science')?.matchedKey).toBe('science')
  expect(dictionary.getStats()).toEqual(stats)
  expect(gunzipSync).toHaveBeenCalledTimes(1)
})

test('合成替换词典按文件内容回退，缺失和损坏时不报告内置词数', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foliopair-dictionary-'))
  const file = join(dir, 'ecdict-core.json.gz')
  try {
    const missing = new OfflineDictionary(file)
    expect(missing.getStats()).toEqual({ entryCount: 0, inflectionCount: 0 })
    expect(missing.lookup('research')).toBeNull()

    writeFileSync(file, gzipSync(JSON.stringify({ words: { research: '研究' }, lemmas: { studies: 'research' } })))
    const replacement = new OfflineDictionary(file)
    expect(replacement.getStats()).toEqual({ entryCount: 1, inflectionCount: 1 })
    expect(replacement.lookup('studies')?.rawTranslation).toBe('研究')
    expect(gunzipSync).toHaveBeenCalledTimes(1)

    writeFileSync(file, 'broken')
    const broken = new OfflineDictionary(file)
    expect(broken.getStats()).toEqual({ entryCount: 0, inflectionCount: 0 })
    expect(broken.lookup('research')).toBeNull()
    expect(gunzipSync).toHaveBeenCalledTimes(2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
