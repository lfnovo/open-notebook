import { zhCN } from './zh-CN';
import { enUS } from './en-US';
import { zhTW } from './zh-TW';
import { ptBR } from './pt-BR';
import { jaJP } from './ja-JP';
import { koKR } from './ko-KR';
import { itIT } from './it-IT';
import { frFR } from './fr-FR';
import { faIR } from './fa-IR';
import { ruRU } from './ru-RU';
import { bnIN } from './bn-IN';
import { caES } from './ca-ES';
import { esES } from './es-ES';
import { deDE } from './de-DE';
import { plPL } from './pl-PL';
import { trTR } from './tr-TR';
import { idID } from './id-ID';
import { arSA } from './ar-SA';
import { heIL } from './he-IL';
import { svSE } from './sv-SE';

export const resources = {
  'zh-CN': { translation: zhCN },
  'en-US': { translation: enUS },
  'zh-TW': { translation: zhTW },
  'pt-BR': { translation: ptBR },
  'ja-JP': { translation: jaJP },
  'ko-KR': { translation: koKR },
  'it-IT': { translation: itIT },
  'fr-FR': { translation: frFR },
  'fa-IR': { translation: faIR },
  'ru-RU': { translation: ruRU },
  'bn-IN': { translation: bnIN },
  'ca-ES': { translation: caES },
  'es-ES': { translation: esES },
  'de-DE': { translation: deDE },
  'pl-PL': { translation: plPL },
  'tr-TR': { translation: trTR },
  'id-ID': { translation: idID },
  'ar-SA': { translation: arSA },
  'he-IL': { translation: heIL },
  'sv-SE': { translation: svSE },
} as const;

export type TranslationKeys = typeof enUS;

export type LanguageCode = keyof typeof resources;

export type Language = {
  code: LanguageCode;
  label: string;
};

export const languages: Language[] = [
  { code: 'en-US', label: 'English' },
  { code: 'tr-TR', label: 'Türkçe' },
  { code: 'ca-ES', label: 'Català' },
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'pt-BR', label: 'Português' },
  { code: 'ja-JP', label: '日本語' },
  { code: 'ko-KR', label: '한국어' },
  { code: 'it-IT', label: 'Italiano' },
  { code: 'fr-FR', label: 'Français' },
  { code: 'fa-IR', label: 'فارسی' },
  { code: 'ru-RU', label: 'Русский' },
  { code: 'bn-IN', label: 'বাংলা' },
  { code: 'es-ES', label: 'Español' },
  { code: 'de-DE', label: 'Deutsch' },
  { code: 'pl-PL', label: 'Polski' },
  { code: 'id-ID', label: 'Bahasa Indonesia' },
  { code: 'ar-SA', label: 'العربية' },
  { code: 'he-IL', label: 'עברית' },
  { code: 'sv-SE', label: 'Svenska' },
];


export { zhCN, enUS, zhTW, ptBR, jaJP, koKR, itIT, frFR, faIR, ruRU, bnIN, caES, esES, deDE, plPL, trTR, idID, arSA, heIL, svSE };
