import type { ClipItem } from '../types'

export const MAX_ITEM_CHARS = 100_000
export const MAX_HTML_BYTES = 500_000
export const HISTORY_LIMIT = 100
const MASK = '••••••••••••'

export function clipboardHtml(html: string | null | undefined): string | null {
  if (!html || html.includes('\0') || !html.includes('StartHTML:')) return null
  return new TextEncoder().encode(html).length <= MAX_HTML_BYTES ? html : null
}

export function makeClipItem(value: string, now = new Date().toISOString(), html: string | null = null): ClipItem {
  return {
    id: crypto.randomUUID(),
    value,
    note: '',
    sensitive: false,
    pairId: null,
    pairSide: null,
    createdAt: now,
    updatedAt: now,
    html: clipboardHtml(html),
  }
}

export function clearItemPair(items: ClipItem[], itemId: string): ClipItem[] {
  const pairId = items.find((item) => item.id === itemId)?.pairId
  if (!pairId) return items
  return items.map((item) => item.pairId === pairId ? { ...item, pairId: null, pairSide: null } : item)
}

export function pairItems(items: ClipItem[], leftId: string, rightId: string, pairId: string): ClipItem[] {
  if (leftId === rightId) return items
  const cleared = clearItemPair(clearItemPair(items, leftId), rightId)
  return cleared.map((item): ClipItem => {
    if (item.id === leftId) return { ...item, pairId, pairSide: 'left' }
    if (item.id === rightId) return { ...item, pairId, pairSide: 'right' }
    return item
  })
}

export function collectClipboardText(
  current: ClipItem[],
  value: string,
  now = new Date().toISOString(),
  html: string | null | undefined = null,
): ClipItem[] {
  if (value.length === 0 || value.length > MAX_ITEM_CHARS) {
    return current
  }
  const richText = clipboardHtml(html)
  const existingIndex = current.findIndex((item) => item.value === value)
  if (existingIndex === 0) {
    const existing = current[0]
    if (!existing || (existing.html ?? null) === richText) return current
    return [{ ...existing, html: richText }, ...current.slice(1)]
  }
  if (existingIndex > 0) {
    const existing = current[existingIndex]
    if (!existing) return current
    return limitHistoryItems([{ ...existing, html: richText }, ...current.filter((_, index) => index !== existingIndex)])
  }
  return limitHistoryItems([makeClipItem(value, now, richText), ...current])
}

export function limitHistoryItems(items: ClipItem[]): ClipItem[] {
  const seenValues = new Set<string>()
  const uniqueItems = items.filter((item) => {
    if (seenValues.has(item.value)) return false
    seenValues.add(item.value)
    return true
  })
  const limited = uniqueItems.slice(0, HISTORY_LIMIT)
  const pairs = new Map<string, ClipItem[]>()
  for (const item of limited) {
    if (!item.pairId) continue
    const pair = pairs.get(item.pairId) ?? []
    pair.push(item)
    pairs.set(item.pairId, pair)
  }

  return limited.map((item) => {
    if (!item.pairId) return item
    const pair = pairs.get(item.pairId) ?? []
    const validPair = pair.length === 2
      && pair.some((entry) => entry.pairSide === 'left')
      && pair.some((entry) => entry.pairSide === 'right')
    return validPair ? item : { ...item, pairId: null, pairSide: null }
  })
}

export function matchesSearch(item: ClipItem, search: string): boolean {
  const query = search.trim().toLocaleLowerCase()
  return query.length === 0 || `${item.note}\n${item.value}`.toLocaleLowerCase().includes(query)
}

export function maskSensitiveValue(value: string): string {
  return value.length === 0 ? '' : MASK
}

export function setPlainTextDragPayload(dataTransfer: DataTransfer, value: string): void {
  dataTransfer.clearData()
  dataTransfer.setData('text/plain', value)
  dataTransfer.effectAllowed = 'copy'
}
