import { createInstance } from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resources } from './locales'
import { languageScript } from './language-script'
import { languageDetection } from './language-detection'
import { languageToDirection } from './language-resolution'

beforeEach(() => {
  localStorage.clear()
  document.documentElement.lang = 'en-US'
  document.documentElement.dir = 'ltr'
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  document.documentElement.lang = 'en-US'
  document.documentElement.dir = 'ltr'
})

async function detectLanguage() {
  // A fresh instance actually initializes from the browser detector, rather
  // than inheriting an already-selected language from the shared singleton.
  const instance = createInstance().use(LanguageDetector)
  await instance.init({
    resources,
    fallbackLng: 'en-US',
    detection: languageDetection,
  })
  return instance.resolvedLanguage
}

describe('document language before hydration', () => {
  it.each([
    ['zh-Hant', 'zh-TW'], ['zh-Hans', 'zh-CN'],
    ['zh-Hant-HK', 'zh-TW'], ['zh-Hans-SG', 'zh-CN'],
  ])('resolves Chinese script preference %s to %s on startup and detection', async (preference, language) => {
    for (const source of ['saved', 'browser']) {
      localStorage.clear()
      vi.spyOn(navigator, 'languages', 'get').mockReturnValue(source === 'browser' ? [preference] : ['en-US'])
      if (source === 'saved') localStorage.setItem('i18nextLng', preference)
      new Function(languageScript)()
      expect(document.documentElement.lang).toBe(language)
      expect(document.documentElement.dir).toBe('ltr')
      expect(await detectLanguage()).toBe(language)
    }
  })
  it.each([['ar', 'ar-SA', 'rtl'], ['fa', 'fa-IR', 'rtl'], ['he', 'he-IL', 'rtl'], ['fr', 'fr-FR', 'ltr'], ['ko', 'ko-KR', 'ltr']])(
    'uses the available translation for regionless %s', async (saved, language, direction) => {
      localStorage.setItem('i18nextLng', saved)
      new Function(languageScript)()
      expect(document.documentElement.lang).toBe(language)
      expect(document.documentElement.dir).toBe(direction)
      expect(await detectLanguage()).toBe(language)
    },
  )
  it.each([
    ['ar-EG', 'ar-SA', 'rtl'], ['ar-AE', 'ar-SA', 'rtl'],
    ['ar-SA-u-nu-arab', 'ar-SA', 'rtl'], ['ar-EG-u-nu-latn', 'ar-SA', 'rtl'],
    ['fa-AF', 'fa-IR', 'rtl'], ['fr-CA', 'fr-FR', 'ltr'], ['pt-PT', 'pt-BR', 'ltr'],
    // iw is the pre-1989 code for Hebrew that some Android and Java browsers still send.
    ['iw', 'he-IL', 'rtl'], ['iw-IL', 'he-IL', 'rtl'],
    ['ko-KR', 'ko-KR', 'ltr'], ['ko-KR-u-nu-latn', 'ko-KR', 'ltr'],
    // Two Chinese variants are registered, so a region alone does not pick one.
    ['zh-HK', 'en-US', 'ltr'],
    // Urdu is right to left but has no translation, so it falls back to English.
    ['ur-PK', 'en-US', 'ltr'],
  ])('resolves regional or extended preference %s to %s on startup and detection', async (preference, language, direction) => {
    for (const source of ['saved', 'browser']) {
      localStorage.clear()
      vi.spyOn(navigator, 'languages', 'get').mockReturnValue(source === 'browser' ? [preference] : ['en-US'])
      if (source === 'saved') localStorage.setItem('i18nextLng', preference)
      new Function(languageScript)()
      expect(document.documentElement.lang).toBe(language)
      expect(document.documentElement.dir).toBe(direction)
      expect(await detectLanguage()).toBe(language)
    }
  })
  it.each([...Object.keys(resources), 'ar', 'fr', 'zh', 'ar-sa', 'ar-EG', 'ar-SA-u-nu-arab', 'he', 'iw', 'ur-PK', 'fr-CA', 'zh-HK', 'zh-Hant', 'ar-SA-x-test', 'invalid_language'])(
    'matches the real detector and translation fallback for saved %s', async (saved) => {
      localStorage.setItem('i18nextLng', saved)
      new Function(languageScript)()
      const beforeHydration = document.documentElement.lang
      const beforeDirection = document.documentElement.dir

      expect(beforeHydration).toBe(await detectLanguage())
      expect(beforeDirection).toBe(languageToDirection(beforeHydration))
    },
  )

  it('sets Arabic direction before any provider renders', () => {
    localStorage.setItem('i18nextLng', 'ar-SA')
    new Function(languageScript)()
    expect(document.documentElement).toHaveAttribute('lang', 'ar-SA')
    expect(document.documentElement).toHaveAttribute('dir', 'rtl')
  })

  it.each(['ar-SA', 'ar'])('uses browser preference %s when nothing is saved', async (language) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([language, 'en-US'])
    new Function(languageScript)()
    expect(document.documentElement.lang).toBe(await detectLanguage())
    expect(document.documentElement.dir).toBe('rtl')
  })

  it.each([
    [['fi-FI', 'fr-FR'], 'fr-FR', 'ltr'],
    [['fi-FI', 'ar-EG', 'fr-FR'], 'ar-SA', 'rtl'],
    // A region alone does not pick a Chinese variant, so the next entry decides.
    [['zh-HK', 'pt-PT'], 'pt-BR', 'ltr'],
    [['fi-FI', 'he-IL'], 'he-IL', 'rtl'],
    [['fi-FI', 'ur-PK'], 'en-US', 'ltr'],
  ])('skips unsupported browser preferences in %j and uses %s', async (languages, language, direction) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages)
    new Function(languageScript)()
    expect(document.documentElement.lang).toBe(language)
    expect(document.documentElement.dir).toBe(direction)
    expect(await detectLanguage()).toBe(language)
  })

  it('uses the browser preference when the saved language has no translation', async () => {
    localStorage.setItem('i18nextLng', 'fi-FI')
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr-CA', 'en-US'])
    new Function(languageScript)()
    expect(document.documentElement.lang).toBe('fr-FR')
    expect(await detectLanguage()).toBe('fr-FR')
  })

  it('still applies the browser preference before hydration when storage is denied', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage unavailable', 'SecurityError')
    })
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ar-SA'])
    new Function(languageScript)()
    expect(document.documentElement.lang).toBe('ar-SA')
    expect(document.documentElement.dir).toBe('rtl')
  })
})
