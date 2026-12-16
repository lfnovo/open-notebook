// Keep this function self-contained: the head script embeds it before the
// client bundle loads so startup and the browser detector use the same rules.
// Returns undefined when no registered translation fits, so the caller can try
// the next preference before falling back.
export function resolveLanguage(preference: string, available: readonly string[]): string | undefined {
  try {
    // baseName drops extension and private-use subtags, which never select a
    // translation (fr-CA-u-nu-latn is still fr-CA).
    const code = new Intl.Locale(preference).baseName
    const parts = code.split('-')
    const script = parts.length > 2 ? parts.slice(0, -1).join('-') : ''
    // The registry uses regional tags for the two Chinese writing systems.
    const chineseVariant = parts[0] === 'zh'
      ? parts[1] === 'Hant' ? 'zh-TW' : parts[1] === 'Hans' ? 'zh-CN' : ''
      : ''
    const match = [code, script, chineseVariant, parts[0]].find(candidate => available.includes(candidate))
    if (match) return match

    // A language with a single registered variant uses it whatever the region
    // (fr, fr-CA and fr-BE all get fr-FR). Do not guess when multiple variants
    // exist (for example Simplified and Traditional Chinese).
    const variants = available.filter(candidate => candidate.split('-')[0] === parts[0])
    if (variants.length === 1) return variants[0]
  } catch {
    // An invalid or unavailable preference matches nothing.
  }
  return undefined
}

// Like resolveLanguage, this is embedded in the head script and must not
// reference module state, so the list of right-to-left languages lives inside.
export function languageToDirection(language: string): 'rtl' | 'ltr' {
  return ['ar', 'fa', 'he', 'ur'].includes(language.split('-')[0]) ? 'rtl' : 'ltr'
}
