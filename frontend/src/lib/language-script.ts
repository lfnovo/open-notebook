import { resources } from './locales'
import { languageToDirection, resolveLanguage } from './language-resolution'

// Runs in <head> before hydration, like themeScript. Only the locale codes are
// embedded, not translation bundles or untrusted localStorage values.
export const languageScript = `
(function() {
  var preferences = [];
  try { preferences.push(localStorage.getItem('i18nextLng')); } catch (e) {}
  preferences = preferences.concat(navigator.languages || [], navigator.language);
  var resolve = ${resolveLanguage.toString()};
  var available = ${JSON.stringify(Object.keys(resources))};
  var language;
  // Same order as the browser detector: the saved language, then each browser
  // preference, then English.
  for (var i = 0; i < preferences.length && !language; i++) {
    if (preferences[i]) language = resolve(preferences[i], available);
  }
  language = language || 'en-US';
  document.documentElement.lang = language;
  document.documentElement.dir = (${languageToDirection.toString()})(language);
})();
`
