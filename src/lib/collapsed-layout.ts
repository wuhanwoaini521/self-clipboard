export const COLLAPSED_VISIBLE_ROWS = 3
export const COLLAPSED_MIN_WINDOW_HEIGHT = 160
export const COLLAPSED_FALLBACK_GAP = 7

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

export function collapsedListHeight(
  rowHeights: readonly number[],
  gap: number,
  visibleRows: number = COLLAPSED_VISIBLE_ROWS,
): number {
  const count = Math.min(Math.max(visibleRows, 0), rowHeights.length)
  if (count <= 0) return 0
  const rows = rowHeights.slice(0, count).reduce((sum, height) => sum + finiteNonNegative(height), 0)
  const gaps = finiteNonNegative(gap) * (count - 1)
  return Math.ceil(rows + gaps)
}

export function collapsedChromeHeight(parts: {
  above: number
  sectionPaddingBottom: number
  footerHeight: number
  shellBorderBottom: number
}): number {
  const total = finiteNonNegative(parts.above)
    + finiteNonNegative(parts.sectionPaddingBottom)
    + finiteNonNegative(parts.footerHeight)
    + finiteNonNegative(parts.shellBorderBottom)
  return Math.ceil(total)
}

export function collapsedWindowHeight(
  chromeHeight: number,
  listHeight: number,
  minHeight: number = COLLAPSED_MIN_WINDOW_HEIGHT,
): number {
  return Math.max(finiteNonNegative(minHeight), Math.ceil(finiteNonNegative(chromeHeight) + finiteNonNegative(listHeight)))
}

export function collapsedSizeRequestIsCurrent(
  requestGeneration: number,
  currentGeneration: number,
  collapsed: boolean,
  userSized: boolean,
): boolean {
  return requestGeneration === currentGeneration && collapsed && !userSized
}
