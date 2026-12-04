import { describe, expect, it } from 'vitest'
import {
  COLLAPSED_FALLBACK_GAP,
  COLLAPSED_MIN_WINDOW_HEIGHT,
  COLLAPSED_VISIBLE_ROWS,
  collapsedChromeHeight,
  collapsedListHeight,
  collapsedSizeRequestIsCurrent,
  collapsedWindowHeight,
} from './collapsed-layout'

describe('collapsed layout', () => {
  it('uses the first three rows and the gaps between them', () => {
    expect(COLLAPSED_VISIBLE_ROWS).toBe(3)
    expect(COLLAPSED_FALLBACK_GAP).toBe(7)
    expect(COLLAPSED_MIN_WINDOW_HEIGHT).toBe(160)
    expect(collapsedListHeight([30, 30, 30, 30], 7)).toBe(104)
    expect(collapsedListHeight([30, 30], 7)).toBe(67)
    expect(collapsedListHeight([30], 7)).toBe(30)
    expect(collapsedListHeight([], 7)).toBe(0)
  })

  it('ceils fractional rows and ignores invalid gap or height', () => {
    expect(collapsedListHeight([30.2, 30.2, 30.2], 7)).toBe(105)
    expect(collapsedListHeight([30, 30, 30], 0)).toBe(90)
    expect(collapsedListHeight([30, -5, 30], Number.NaN)).toBe(60)
  })

  it('adds chrome and respects the 160px window minimum', () => {
    expect(collapsedChromeHeight({
      above: 111,
      sectionPaddingBottom: 4,
      footerHeight: 32,
      shellBorderBottom: 1,
    })).toBe(148)
    expect(collapsedWindowHeight(148, 104)).toBe(252)
    expect(collapsedWindowHeight(100, 40)).toBe(160)
    expect(collapsedChromeHeight({
      above: 141,
      sectionPaddingBottom: 4,
      footerHeight: 32,
      shellBorderBottom: 1,
    })).toBe(178)
    expect(collapsedWindowHeight(178, 104)).toBe(282)
  })

  it('drops a collapsed resize that the user already superseded', () => {
    expect(collapsedSizeRequestIsCurrent(1, 1, true, false)).toBe(true)
    expect(collapsedSizeRequestIsCurrent(1, 2, true, false)).toBe(false)
    expect(collapsedSizeRequestIsCurrent(1, 1, false, false)).toBe(false)
    expect(collapsedSizeRequestIsCurrent(1, 1, true, true)).toBe(false)
  })
})
