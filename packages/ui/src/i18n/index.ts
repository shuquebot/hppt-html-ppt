// Minimal i18n layer: ICU messages, locale negotiation and Intl helpers.
// Add a language by adding a JSON file with the same keys and listing it in LOCALES.
import { IntlMessageFormat } from 'intl-messageformat'
import en from './en.json'
import zhCN from './zh-CN.json'

export type MessageKey = keyof typeof en

export const LOCALES = [
  { code: 'en', name: 'English', messages: en },
  { code: 'zh-CN', name: '简体中文', messages: zhCN },
] as const

export type LocaleCode = (typeof LOCALES)[number]['code']
export type LocalePreference = LocaleCode | 'system'

/** Picks the best supported locale for the user's preferred languages. */
export function negotiate(preferred: readonly string[] = navigator.languages): LocaleCode {
  for (const tag of preferred) {
    const lower = tag.toLowerCase()
    const exact = LOCALES.find((l) => l.code.toLowerCase() === lower)
    if (exact) return exact.code
    // Simplified Chinese covers zh, zh-CN, zh-SG and zh-Hans-*; Traditional Chinese falls through for now.
    if (lower === 'zh' || lower.startsWith('zh-cn') || lower.startsWith('zh-sg') || lower.startsWith('zh-hans')) return 'zh-CN'
    const base = LOCALES.find((l) => l.code.split('-')[0] === lower.split('-')[0] && !lower.startsWith('zh'))
    if (base) return base.code
  }
  return 'en'
}

export function resolveLocale(pref: LocalePreference): LocaleCode {
  return pref === 'system' ? negotiate() : pref
}

const cache = new Map<string, IntlMessageFormat>()

export type Translator = ((key: MessageKey, values?: Record<string, unknown>) => string) & {
  locale: LocaleCode
}

export function createTranslator(locale: LocaleCode): Translator {
  const table = (LOCALES.find((l) => l.code === locale) ?? LOCALES[0]).messages as Record<string, string>
  const t = ((key: MessageKey, values?: Record<string, unknown>) => {
    const source = table[key] ?? (en as Record<string, string>)[key] ?? key
    const id = locale + '\u0000' + key
    let format = cache.get(id)
    if (!format) {
      format = new IntlMessageFormat(source, locale)
      cache.set(id, format)
    }
    return String(format.format(values as Record<string, string>))
  }) as Translator
  t.locale = locale
  return t
}

/** "3 minutes ago", "yesterday", "刚刚"… */
export function relativeTime(t: Translator, at: number, now = Date.now()): string {
  const seconds = Math.round((at - now) / 1000)
  if (Math.abs(seconds) < 45) return t('time.justNow')
  const rtf = new Intl.RelativeTimeFormat(t.locale, { numeric: 'auto' })
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ]
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit)
  }
  return t('time.justNow')
}
