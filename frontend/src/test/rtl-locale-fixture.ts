import type * as Locales from '@/lib/locales'

// The direction machinery is tested against a registered right-to-left locale.
// Until a real one ships, tests register this stand-in through
// `vi.mock('@/lib/locales', ...)`: English strings under an Arabic code, with
// one translated title so tests can tell the bundle apart from en-US.
export const RTL_SOURCES_TITLE = 'المصادر'

export function withRtlLocale(actual: typeof Locales) {
  const translation = {
    ...actual.enUS,
    sources: { ...actual.enUS.sources, title: RTL_SOURCES_TITLE },
  }
  return {
    ...actual,
    resources: { ...actual.resources, 'ar-SA': { translation } },
    languages: [...actual.languages, { code: 'ar-SA', label: 'العربية' }],
  }
}
