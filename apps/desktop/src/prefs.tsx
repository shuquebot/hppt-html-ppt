// User preferences (language, appearance, presenting, sound devices) and the translator, shared through React context.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createTranslator, resolveLocale, type LocalePreference, type Translator } from '@hppt/ui/i18n'
import { applyAppearance, type Appearance } from '@hppt/ui/theme'
import { setWindowTheme } from './native'
import type { MicChoice, OutputChoice, SavedDevice } from './audio'

const KEY = 'hppt.prefs.v1'

/** Speaker notes text size in the presenter view, in CSS pixels. */
export const NOTES_SIZE = { min: 14, max: 40, step: 2, default: 20 }

interface Prefs {
  language: LocalePreference
  appearance: Appearance
  /** Display key, legacy monitor name, 'auto' or 'single'. */
  audienceScreen: string
  videoRetry: boolean
  presenterFullscreen: boolean
  smooth3D: boolean
  notesSize: number
  /** Where deck sound goes; null follows the system default output. Per computer. */
  audioOutput: OutputChoice
  /** The microphone decks hear, or 'off' so no deck ever gets one. Per computer. */
  microphone: MicChoice
}

function readDevice(value: unknown): SavedDevice | null {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== 'object' || typeof v.id !== 'string' || typeof v.label !== 'string') return null
  if (!v.id && !v.label) return null
  return { id: v.id.slice(0, 300), label: v.label.slice(0, 300) }
}

const readMic = (value: unknown): MicChoice => (value === 'off' ? 'off' : readDevice(value) ?? 'default')

const clampNotes = (n: number) => Math.min(NOTES_SIZE.max, Math.max(NOTES_SIZE.min, Math.round(n)))

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return {
      language: raw.language === 'en' || raw.language === 'zh-CN' ? raw.language : 'system',
      appearance: raw.appearance === 'light' || raw.appearance === 'dark' ? raw.appearance : 'system',
      audienceScreen: typeof raw.audienceScreen === 'string' && raw.audienceScreen ? raw.audienceScreen.slice(0, 200) : 'auto',
      videoRetry: raw.videoRetry !== false,
      presenterFullscreen: raw.presenterFullscreen === true,
      smooth3D: raw.smooth3D === true,
      notesSize: typeof raw.notesSize === 'number' && Number.isFinite(raw.notesSize) ? clampNotes(raw.notesSize) : NOTES_SIZE.default,
      audioOutput: readDevice(raw.audioOutput),
      microphone: readMic(raw.microphone),
    }
  } catch {
    return {
      language: 'system',
      appearance: 'system',
      audienceScreen: 'auto',
      videoRetry: true,
      presenterFullscreen: false,
      smooth3D: false,
      notesSize: NOTES_SIZE.default,
      audioOutput: null,
      microphone: 'default',
    }
  }
}

interface PrefsContext extends Prefs {
  t: Translator
  setLanguage(language: LocalePreference): void
  setAppearance(appearance: Appearance): void
  setAudienceScreen(name: string): void
  setVideoRetry(enabled: boolean): void
  setPresenterFullscreen(fullscreen: boolean): void
  setSmooth3D(enabled: boolean): void
  setNotesSize(size: number): void
  setAudioOutput(output: OutputChoice): void
  setMicrophone(mic: MicChoice): void
}

const Context = createContext<PrefsContext | null>(null)

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState(load)
  const [systemTick, setSystemTick] = useState(0)

  // Re-resolve "system" language when the OS language list changes.
  useEffect(() => {
    const onChange = () => setSystemTick((n) => n + 1)
    window.addEventListener('languagechange', onChange)
    return () => window.removeEventListener('languagechange', onChange)
  }, [])

  const locale = resolveLocale(prefs.language)
  const t = useMemo(() => createTranslator(locale), [locale, systemTick])

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  }, [prefs])

  useEffect(() => {
    document.documentElement.lang = locale
    document.title = t('app.name')
  }, [locale, t])

  useEffect(() => {
    applyAppearance(prefs.appearance)
    void setWindowTheme(prefs.appearance)
  }, [prefs.appearance])

  const value: PrefsContext = {
    ...prefs,
    t,
    setLanguage: (language) => setPrefs((p) => ({ ...p, language })),
    setAppearance: (appearance) => setPrefs((p) => ({ ...p, appearance })),
    setAudienceScreen: (audienceScreen) => setPrefs((p) => ({ ...p, audienceScreen: audienceScreen || 'auto' })),
    setVideoRetry: (videoRetry) => setPrefs((p) => ({ ...p, videoRetry })),
    setPresenterFullscreen: (presenterFullscreen) => setPrefs((p) => ({ ...p, presenterFullscreen })),
    setSmooth3D: (smooth3D) => setPrefs((p) => ({ ...p, smooth3D })),
    setNotesSize: (size) => setPrefs((p) => ({ ...p, notesSize: clampNotes(size) })),
    setAudioOutput: (audioOutput) => setPrefs((p) => ({ ...p, audioOutput: readDevice(audioOutput) })),
    setMicrophone: (microphone) => setPrefs((p) => ({ ...p, microphone: readMic(microphone) })),
  }
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function usePrefs(): PrefsContext {
  const ctx = useContext(Context)
  if (!ctx) throw new Error('usePrefs must be used inside PrefsProvider')
  return ctx
}
