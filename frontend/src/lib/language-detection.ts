import { resources } from './locales'
import { resolveLanguage } from './language-resolution'

export const languageDetection = {
  order: ['localStorage', 'navigator'],
  caches: ['localStorage'],
  // i18next takes the first non-empty entry of the detected list, so an empty
  // string makes it move on to the next preference (and to fallbackLng when
  // none is left).
  convertDetectedLanguage: (preference: string) => resolveLanguage(preference, Object.keys(resources)) ?? '',
}
