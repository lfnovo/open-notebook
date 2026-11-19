import { format, formatDistanceStrict } from 'date-fns'
import { describe, expect, it } from 'vitest'
import { format, formatDistance } from 'date-fns'
import { enUS, it as itLocale } from 'date-fns/locale'

import { languages } from '@/lib/locales'
import { formatDate, formatDateTime, getDateLocale } from './date-locale'

describe('getDateLocale', () => {
  it('formats Italian dates in Italian', () => {
    expect(getDateLocale('it-IT')).toBe(itLocale)
  })

  it('formats Korean calendar dates and relative time', () => {
    const locale = getDateLocale('ko-KR')
    const start = new Date(2026, 10, 13, 12)
    const end = new Date(2026, 10, 16, 12)

    expect(format(start, 'PPP', { locale })).toBe('2026년 11월 13일')
    expect(formatDistance(start, end, { locale, addSuffix: true })).toBe('3일 전')
  })

  it('has a date locale for every registered language', () => {
    for (const { code } of languages) {
      if (code === 'en-US') continue
      expect(getDateLocale(code), code).not.toBe(enUS)
    }
  })

  it('falls back to English for unknown codes', () => {
    expect(getDateLocale('xx-XX')).toBe(enUS)
  })
})

describe('formatDateTime / formatDate', () => {
  const date = new Date(2026, 10, 14, 15, 4)

  it('follows the UI language, not the browser locale', () => {
    expect(formatDate(date, 'en-US')).toBe('Nov 14, 2026')
    expect(formatDate(date, 'pt-BR')).toBe('14 nov 2026')
    expect(formatDateTime(date, 'en-US')).toBe('Nov 14, 2026, 3:04 PM')
    expect(formatDateTime(date, 'de-DE')).toContain('15:04')
  })

  it('returns an empty string for missing or invalid dates', () => {
    expect(formatDateTime(undefined, 'en-US')).toBe('')
    expect(formatDateTime('', 'en-US')).toBe('')
    expect(formatDate('not a date', 'en-US')).toBe('')
  })
})

describe('Saudi Arabic dates', () => {
  it('formats dates and distances with the Saudi locale', () => {
    const locale = getDateLocale('ar-SA')
    expect(locale.code).toBe('ar-SA')
    expect(format(new Date(2026, 8, 20), 'MMMM', { locale })).toBe('سبتمبر')
    expect(formatDistanceStrict(new Date(2026, 8, 20, 12, 2), new Date(2026, 8, 20, 12), { locale })).toBe('دقيقتين')
  })
})

describe('Hebrew dates', () => {
  it('formats dates and distances with the Hebrew locale', () => {
    const locale = getDateLocale('he-IL')
    expect(locale.code).toBe('he')
    expect(format(new Date(2026, 8, 20), 'MMMM', { locale })).toBe('ספטמבר')
    expect(formatDateTime(new Date(2026, 10, 14, 15, 4), 'he-IL')).toBe('14 בנוב׳ 2026, 15:04')
    expect(formatDistanceStrict(new Date(2026, 8, 20, 12, 2), new Date(2026, 8, 20, 12), { locale })).toBe('שתי דקות')
  })
})

describe('Swedish dates', () => {
  it('formats dates and distances with the Swedish locale', () => {
    const locale = getDateLocale('sv-SE')
    expect(locale.code).toBe('sv')
    expect(format(new Date(2026, 8, 20), 'MMMM', { locale })).toBe('september')
    expect(formatDateTime(new Date(2026, 10, 14, 15, 4), 'sv-SE')).toContain('15:04')
    expect(formatDistanceStrict(new Date(2026, 8, 20, 12, 2), new Date(2026, 8, 20, 12), { locale })).toBe('två minuter')
  })
})
