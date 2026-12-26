import { describe, expect, it } from 'vitest'

import { formatNumber } from './format-number'

describe('formatNumber', () => {
  it('keeps counts under a thousand as they are', () => {
    expect(formatNumber(0)).toBe('0')
    expect(formatNumber(999)).toBe('999')
  })

  it('uses K and M with one decimal', () => {
    expect(formatNumber(1000)).toBe('1.0K')
    expect(formatNumber(1500)).toBe('1.5K')
    expect(formatNumber(999949)).toBe('999.9K')
    expect(formatNumber(1000000)).toBe('1.0M')
    expect(formatNumber(2345678)).toBe('2.3M')
  })

  it('moves to M when the count rounds up to a thousand K', () => {
    expect(formatNumber(999950)).toBe('1.0M')
    expect(formatNumber(999999)).toBe('1.0M')
  })
})
