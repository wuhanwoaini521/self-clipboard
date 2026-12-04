import { describe, expect, it, vi } from 'vitest'
import type { ClipItem } from '../types'
import {
  collectClipboardText,
  clearItemPair,
  HISTORY_LIMIT,
  maskSensitiveValue,
  MAX_ITEM_CHARS,
  pairItems,
  setPlainTextDragPayload,
} from './clip-utils'

function item(id: string, value: string): ClipItem {
  return { id, value, note: '', sensitive: false, pairId: null, pairSide: null, createdAt: '', updatedAt: '' }
}

describe('clipboard history', () => {
  it('keeps exact text and merges adjacent duplicates', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'new-id' })
    const initial = [item('old', 'x')]
    const result = collectClipboardText(initial, '中\n A! ', 'now')
    expect(result[0]).toMatchObject({ id: 'new-id', value: '中\n A! ', createdAt: 'now', html: null })
    expect(collectClipboardText(result, '中\n A! ')).toBe(result)
    vi.unstubAllGlobals()
  })

  it('keeps a hyperlink payload with the copied text and drops it when the same text is copied plain', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'new-id' })
    const html = 'Version:0.9\r\nStartHTML:0000000105\r\n<a href="https://example.test">规格</a>'
    const captured = collectClipboardText([], '规格', 'now', html)
    expect(captured[0]?.html).toBe(html)
    const plain = collectClipboardText(captured, '规格', 'later', null)
    expect(plain[0]?.html).toBeNull()
    expect(collectClipboardText([], '规格', 'now', 'https://example.test')[0]?.html).toBeNull()
    vi.unstubAllGlobals()
  })

  it('ignores empty and over-limit content and keeps history bounded', () => {
    const initial = [item('first', 'first')]
    expect(collectClipboardText(initial, '')).toBe(initial)
    expect(collectClipboardText(initial, 'x'.repeat(MAX_ITEM_CHARS + 1))).toBe(initial)
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'next') })
    const full = Array.from({ length: HISTORY_LIMIT }, (_, index) => item(String(index), String(index)))
    expect(collectClipboardText(full, 'another')).toHaveLength(HISTORY_LIMIT)
    vi.unstubAllGlobals()
  })

  it('pairs two entries in the requested left-to-right order and can unpair either side', () => {
    const items = [item('password', 'fake-password'), item('account', 'fake-account'), item('other', 'fake-other')]
    const paired = pairItems(items, 'account', 'password', 'pair-1')
    expect(paired.find((entry) => entry.id === 'account')).toMatchObject({ pairId: 'pair-1', pairSide: 'left' })
    expect(paired.find((entry) => entry.id === 'password')).toMatchObject({ pairId: 'pair-1', pairSide: 'right' })
    expect(clearItemPair(paired, 'password').filter((entry) => entry.id !== 'other'))
      .toEqual([item('password', 'fake-password'), item('account', 'fake-account')])
  })
})

describe('sensitive display and drag payload', () => {
  it('masks content without changing the stored value', () => {
    expect(maskSensitiveValue('real-value')).toBe('••••••••••••')
    expect(maskSensitiveValue('')).toBe('')
  })

  it('clears other drag formats and exports only plain text with copy semantics', () => {
    const calls: unknown[][] = []
    const transfer = {
      clearData: () => calls.push(['clear']),
      setData: (type: string, data: string) => calls.push(['set', type, data]),
      effectAllowed: 'all' as DataTransfer['effectAllowed'],
    } as unknown as DataTransfer
    setPlainTextDragPayload(transfer, 'p@ss\nword')
    expect(calls).toEqual([['clear'], ['set', 'text/plain', 'p@ss\nword']])
    expect(transfer.effectAllowed).toBe('copy')
  })
})
