import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LOCALES, type LocalePreference, type MessageKey } from '@hppt/ui/i18n'
import type { Appearance } from '@hppt/ui/theme'
import { usePrefs } from './prefs'
import { closeDeck, inTauri, isMac, openDeckSource, openWebsite, shortcut, website, type DeckHandle } from './native'
import { displayKey, listScreens, lowPower, powerHint, planScreens, sameScreen, type ScreenList } from './screens'
import { DeckFrame } from './DeckFrame'
import { ChevronRightIcon } from './icons'
import {
  findSaved,
  openSoundSettings,
  PROBE_DECK,
  readRoute,
  routed,
  soundCopy,
  unlockDeviceNames,
  useAudioDevices,
  useMicLevel,
  type OutputChoice,
  type MicChoice,
  type RouteStatus,
} from './audio'

type Tab = 'general' | 'audio' | 'help' | 'about'

const VERSION = '0.2.3'

export function Settings({ onClose, onSample }: { onClose: () => void; onSample: () => void }) {
  const { t } = usePrefs()
  const [tab, setTab] = useState<Tab>('general')
  const sheetRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    sheetRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      previous?.focus()
    }
  }, [onClose])

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={t('settings.title')} tabIndex={-1} ref={sheetRef}>
        <div className="sheet-head">
          <Segmented<Tab>
            label={t('settings.title')}
            value={tab}
            onChange={setTab}
            options={[
              { value: 'general', label: t('settings.tab.general') },
              { value: 'audio', label: t('settings.tab.audio') },
              { value: 'help', label: t('settings.tab.help') },
              { value: 'about', label: t('settings.tab.about') },
            ]}
          />
        </div>
        <div className="sheet-body">
          {tab === 'general' && <General />}
          {tab === 'audio' && <AudioSettings />}
          {tab === 'help' && <Help onSample={onSample} />}
          {tab === 'about' && <About />}
        </div>
        <div className="sheet-foot">
          <button className="button primary" onClick={onClose}>
            {t('settings.done')}
          </button>
        </div>
      </div>
    </div>
  )
}

function General() {
  const { t, appearance, setAppearance } = usePrefs()
  return (
    <div className="form">
      <Row label={t('settings.appearance')}>
        <Segmented<Appearance>
          label={t('settings.appearance')}
          value={appearance}
          onChange={setAppearance}
          options={[
            { value: 'system', label: t('settings.appearance.system') },
            { value: 'light', label: t('settings.appearance.light') },
            { value: 'dark', label: t('settings.appearance.dark') },
          ]}
        />
      </Row>
      <Row label={t('settings.language')}>
        <LanguageSelect />
      </Row>
      {inTauri && <AudienceScreen />}
    </div>
  )
}

function LanguageSelect() {
  const { t, language, setLanguage } = usePrefs()
  return (
    <select
      className="select"
      value={language}
      aria-label={t('settings.language')}
      onChange={(e) => setLanguage(e.target.value as LocalePreference)}
    >
      <option value="system">{t('settings.language.system')}</option>
      {LOCALES.map((l) => (
        // Language names are always shown in their own language.
        <option key={l.code} value={l.code} lang={l.code}>
          {l.name}
        </option>
      ))}
    </select>
  )
}

function useDisplays() {
  const [list, setList] = useState<(ScreenList & { suggested: string }) | null>(null)
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      const result = await listScreens().catch(() => ({ screens: [], current: null, audience: false }))
      const plan = result.screens.length > 1 ? await planScreens('auto').catch(() => null) : null
      const suggested = plan && result.screens.some((s) => sameScreen(s, plan.audience)) ? displayKey(plan.audience) : 'single'
      if (alive) setList({ ...result, suggested })
    }
    void refresh()
    const timer = setInterval(refresh, 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])
  return list
}

function ScreenSelect({ list, value, onChange, automatic = false }: {
  list: ScreenList
  value: string
  onChange: (value: string) => void
  automatic?: boolean
}) {
  const { t } = usePrefs()
  const displays = list.screens.length > 1 ? list.screens : []
  const missing = value !== 'single' && value !== 'auto' && !displays.some((s) => displayKey(s) === value)
  return (
    <select className="select screen-select" autoFocus={!automatic} value={value} aria-label={t('settings.audienceScreen')} onChange={(e) => onChange(e.target.value)}>
      {automatic && <option value="auto">{t('settings.audienceScreen.auto')}</option>}
      {displays.map((s, i) => (
        <option key={displayKey(s)} value={displayKey(s)}>
          {t(i === list.current ? 'setup.current' : 'setup.display', { n: i + 1, name: s.name, width: s.width, height: s.height })}
        </option>
      ))}
      <option value="single">{t('setup.single')}</option>
      {missing && <option disabled value={value}>{t('settings.audienceScreen.missing', { name: value.replace(/^display:[^:]*:/, '') })}</option>}
    </select>
  )
}

// Older preferences identified monitors by name alone.
function resolveScreen(list: ScreenList, saved: string) {
  const match = list.screens.find((s) => s.name === saved)
  return match ? displayKey(match) : saved
}

function AudienceScreen() {
  const { t, audienceScreen, setAudienceScreen } = usePrefs()
  const list = useDisplays()
  if (!list) return null
  return (
    <>
      <Row label={t('settings.audienceScreen')}>
        <ScreenSelect list={list} value={resolveScreen(list, audienceScreen)} onChange={setAudienceScreen} automatic />
      </Row>
      <p className="row-hint">{t('settings.audienceScreen.hint')}</p>
    </>
  )
}

export function ShowSetup({ path, name, onStart, onCancel }: { path: string; name: string; onStart: (allowMic: boolean) => void; onCancel: () => void }) {
  const { t, audienceScreen, setAudienceScreen, presenterFullscreen, setPresenterFullscreen, smooth3D, setSmooth3D,
    videoRetry, setVideoRetry, audioOutput, setAudioOutput, microphone, setMicrophone } = usePrefs()
  const [output, setOutput] = useState(audioOutput)
  const [mic, setMic] = useState(microphone)
  const [allowMic, setAllowMic] = useState(false)
  const list = useDisplays()
  const dialog = useRef<HTMLDialogElement>(null)
  const [choice, setChoice] = useState<string | null>(null)
  const [retry, setRetry] = useState(videoRetry)
  const [savingPower, setSavingPower] = useState(false)
  const [hint, setHint] = useState<MessageKey>()
  useEffect(() => {
    if (!savingPower) return
    let alive = true
    void powerHint(path).then((kind) => {
      if (alive) setHint(kind === 'video' ? 'setup.lowVideo' : kind === 'graphics' ? 'setup.lowGraphics' : undefined)
    })
    return () => { alive = false }
  }, [path, savingPower])
  useEffect(() => {
    if (!inTauri || !isMac) return
    let alive = true
    const refresh = () => lowPower().then((on) => { if (alive) setSavingPower(on) })
    void refresh()
    const timer = setInterval(refresh, 3000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  const [fullscreen, setFullscreen] = useState(presenterFullscreen)
  const [smooth, setSmooth] = useState(smooth3D)
  const [advanced, setAdvanced] = useState(false)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (!list || choice !== null) return
    const saved = resolveScreen(list, audienceScreen)
    setChoice(saved === 'auto' || list.screens.length < 2 ? list.suggested : saved)
  }, [list, choice, audienceScreen])
  const single = choice === 'single'
  const ready = choice && list && (single || (list.screens.length > 1 && list.screens.some((s) => displayKey(s) === choice)))
  return (
    <dialog className="sheet setup" ref={dialog} aria-labelledby="setup-title" onCancel={onCancel}>
      <form onSubmit={(e) => {
        e.preventDefault()
        if (!ready || !choice) return
        // A temporarily disconnected projector must not erase the saved preference.
        if (list.screens.length > 1) setAudienceScreen(choice)
        setVideoRetry(retry)
        setPresenterFullscreen(fullscreen)
        setSmooth3D(smooth)
        setAudioOutput(output)
        setMicrophone(mic)
        onStart(allowMic && mic !== 'off')
      }}>
        <header className="dialog-head">
          <h2 id="setup-title">{t('setup.title')}</h2>
          <p className="setup-name" title={name}>{name}</p>
        </header>
        <div className="dialog-body">
          {list && choice && (
            <>
              <label className="field">
                <span className="field-label">{t('settings.audienceScreen')}</span>
                <ScreenSelect list={list} value={choice} onChange={setChoice} />
              </label>
              <p className="field-note">{!ready ? t('setup.disconnected') : t(single ? 'setup.singleHint' : 'setup.dualHint')}</p>
            </>
          )}
          <label className="field-row">
            <span className="field-label">{t('settings.language')}</span>
            <LanguageSelect />
          </label>
          {savingPower && hint && <p className="field-note" role="status">{t(hint)}</p>}
          <div className="setup-advanced">
            <button
              type="button"
              className="advanced-toggle"
              aria-expanded={advanced}
              aria-controls="setup-options"
              onClick={() => setAdvanced((open) => !open)}
            >
              <ChevronRightIcon size={16} />
              {t('setup.advanced')}
            </button>
            <div id="setup-options" hidden={!advanced}>
              {advanced && (
                <>
                  <label className="field-row">
                    <span className="field-label">{t(single ? 'setup.full' : 'setup.controllerFull')}</span>
                    <input className="switch" type="checkbox" role="switch" checked={fullscreen} onChange={(e) => setFullscreen(e.target.checked)} />
                  </label>
                  <label className="field-row">
                    <span className="field-label">{t('setup.smooth3D')}</span>
                    <input className="switch" type="checkbox" role="switch" checked={smooth}
                      aria-describedby="smooth-hint" onChange={(e) => setSmooth(e.target.checked)} />
                  </label>
                  <p className="field-note" id="smooth-hint">{t('setup.smoothHint')}</p>
                  {inTauri && isMac && (
                    <label className="field-row">
                      <span className="field-label">{t('setup.videoRetry')}</span>
                      <input className="switch" type="checkbox" role="switch" checked={retry}
                        onChange={(e) => setRetry(e.target.checked)} />
                    </label>
                  )}
                  <AudioControls output={output} onOutput={setOutput} mic={mic} onMic={(choice) => {
                    setMic(choice)
                    setAllowMic(false)
                  }} />
                  {mic !== 'off' && (
                    <label className="field-row">
                      <span className="field-label">{t('audio.allowShow')}</span>
                      <input className="switch" type="checkbox" role="switch" checked={allowMic} onChange={(e) => setAllowMic(e.target.checked)} />
                    </label>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
        <footer className="dialog-foot">
          <button className="button large" type="button" onClick={onCancel}>{t('common.cancel')}</button>
          <button className="button primary large" type="submit" disabled={!ready}>{t('setup.start')}</button>
        </footer>
      </form>
    </dialog>
  )
}

/** Both entry points use the same device selectors. Only setup stages changes until Start. */
function AudioSettings() {
  const { t, audioOutput, setAudioOutput, microphone, setMicrophone } = usePrefs()
  return (
    <>
      <AudioControls output={audioOutput} onOutput={setAudioOutput} mic={microphone} onMic={setMicrophone} />
      <p className="row-hint">{t('audio.micHint')}</p>
    </>
  )
}

function AudioControls({ output, onOutput, mic, onMic }: {
  output: OutputChoice
  onOutput: (value: OutputChoice) => void
  mic: MicChoice
  onMic: (value: MicChoice) => void
}) {
  const { t } = usePrefs()
  const { list, loaded, refresh } = useAudioDevices()
  const [access, setAccess] = useState<'idle' | 'asking' | 'denied' | 'unavailable'>('idle')
  const [testing, setTesting] = useState(false)
  const speaker = findSaved(output, list.outputs, list.labelled)
  const savedMic = typeof mic === 'object' ? mic : null
  const input = findSaved(savedMic, list.inputs, list.labelled)
  const outputValue = output ? speaker.device?.id ?? '__saved' : ''
  const micValue = mic === 'off' ? '__off' : savedMic ? input.device?.id ?? '__saved' : ''
  const defaultName = (name: string, kind: 'output' | 'input') => name
    ? t('audio.systemDefaultNamed', { name })
    : t(kind === 'output' ? 'audio.systemDefault' : 'audio.systemDefaultMic')
  const outputName = defaultName(list.defaultOutput, 'output')
  const micName = defaultName(list.defaultInput, 'input')
  const missing = (label: string, lost: boolean) => lost ? t('settings.audienceScreen.missing', { name: label }) : label
  const canCapture = typeof navigator.mediaDevices?.getUserMedia === 'function'
  const canTest = canCapture && mic !== 'off' && input.presence !== 'missing'
  const askNames = async () => {
    setAccess('asking')
    const result = await unlockDeviceNames()
    await refresh()
    setAccess(result === 'granted' ? 'idle' : result)
  }

  useEffect(() => {
    if (!canTest) setTesting(false)
  }, [canTest])

  return (
    <section className="audio-controls" aria-label={t('settings.tab.audio')}>
      <div className="device-row">
        <span className="field-label">{t('audio.output')}</span>
        <select
          className="select"
          value={outputValue}
          title={output?.label || outputName}
          aria-label={t('audio.output')}
          onChange={(e) => {
            if (e.target.value === '__system') {
              void openSoundSettings()
              return
            }
            onOutput(list.outputs.find((d) => d.id === e.target.value) ?? null)
          }}
        >
          <option value="">{outputName}</option>
          {list.outputs.map((d, i) => (
            <option key={d.id} value={d.id}>{d.label || t('audio.unnamedOutput', { n: i + 1 })}</option>
          ))}
          {outputValue === '__saved' && output && (
            <option disabled value="__saved">{missing(output.label || t('audio.unnamedOutput', { n: 1 }), speaker.presence === 'missing')}</option>
          )}
          {inTauri && <option value="__system">{t('audio.switchSystem')}</option>}
        </select>
        <SoundTest key={JSON.stringify([outputValue, output, list.defaultOutput, speaker.presence])} output={speaker.device ?? output}
          defaultName={list.defaultOutput} missing={speaker.presence === 'missing'} />
      </div>
      <div className="device-row">
        <span className="field-label">{t('audio.microphone')}</span>
        <select
          className="select"
          value={micValue}
          title={mic === 'off' ? t('audio.micOff') : savedMic?.label || micName}
          aria-label={t('audio.microphone')}
          onChange={(e) => {
            setTesting(false)
            const v = e.target.value
            onMic(v === '__off' ? 'off' : list.inputs.find((d) => d.id === v) ?? 'default')
          }}
        >
          <option value="">{micName}</option>
          {list.inputs.map((d, i) => (
            <option key={d.id} value={d.id}>{d.label || t('audio.unnamedInput', { n: i + 1 })}</option>
          ))}
          {micValue === '__saved' && savedMic && (
            <option disabled value="__saved">{missing(savedMic.label || t('audio.unnamedInput', { n: 1 }), input.presence === 'missing')}</option>
          )}
          <option value="__off">{t('audio.micOff')}</option>
        </select>
        <button type="button" className="button" aria-pressed={testing}
          disabled={!canTest || access === 'asking'} onClick={() => setTesting(!testing)}>
          {t(testing ? 'audio.stopTest' : 'audio.testMic')}
        </button>
        <MicMeter choice={input.device ?? mic} enabled={testing && canTest} />
        {input.presence === 'missing' && <p className="row-hint" role="status">{t('audio.micLost', { name: savedMic?.label ?? '' })}</p>}
      </div>
      {loaded && !list.labelled && !testing && (
        <p className="row-hint" role="status">
          {!list.available || !canCapture || access === 'unavailable' ? t('audio.unavailable') : access === 'denied' ? t('audio.namesDenied') : t('audio.namesHint')}{' '}
          {list.available && canCapture && (
            <button type="button" className="link-button" onClick={askNames} disabled={access === 'asking'}>
              {t('audio.namesAllow')}
            </button>
          )}
          {access === 'denied' && inTauri && <PrivacyLink />}
        </p>
      )}
    </section>
  )
}

function PrivacyLink() {
  const { t } = usePrefs()
  return <button type="button" className="link-button" onClick={() => void openSoundSettings('microphone')}>{t('audio.openPrivacy')}</button>
}

/** The test tone uses a sandboxed deck. It never receives microphone permission. */
function SoundTest({ output, defaultName, missing }: { output: OutputChoice; defaultName: string; missing: boolean }) {
  const { t } = usePrefs()
  const [handle, setHandle] = useState<DeckHandle | null>(null)
  const [play, setPlay] = useState(0)
  const [route, setRoute] = useState<RouteStatus | null>(null)
  const [support, setSupport] = useState<boolean | null>(null)
  const [result, setResult] = useState<'idle' | 'playing' | 'failed'>('idle')

  useEffect(() => {
    let opened: DeckHandle | null = null
    let alive = true
    void openDeckSource(PROBE_DECK).then(
      (h) => {
        opened = h
        if (alive) setHandle(h)
        else void closeDeck(h)
      },
      () => alive && setResult('failed'),
    )
    return () => {
      alive = false
      if (opened) void closeDeck(opened)
    }
  }, [])

  const audio = soundCopy(output, 'off', { muted: false, micDeclared: false })
  // Steps 1 and 2 both play the tone. Alternating replays it.
  const index = play === 0 ? 0 : 2 - (play % 2)
  const fallback = output && route && (!routed(route) || support === false)
  const name = output?.label || defaultName || t('audio.systemDefault')
  let status = ''
  if (missing) status = t('audio.mutedLost', { name })
  else if (result === 'failed') status = t('audio.testFailed')
  else if (fallback) status = t('audio.testFallback', { name })
  else if (result === 'playing') status = t('audio.testPlayed', { name })
  else if (support === false) status = t('audio.noRouting')

  return (
    <>
      <button type="button" className="button" disabled={!handle || !route || missing}
        onClick={() => { setResult('idle'); setPlay((n) => n + 1) }}>
        {t('audio.testPlay')}
      </button>
      {status && (
        <p className="row-hint" role="status">
          {status}{' '}
          {inTauri && (
            <button type="button" className="link-button" onClick={() => void openSoundSettings()}>
              {t('audio.openSound')}
            </button>
          )}
        </p>
      )}
      {handle && (
        <div className="audio-probe" aria-hidden>
          <DeckFrame
            src={handle.src}
            srcdoc={handle.srcdoc}
            title={t('audio.test')}
            index={index}
            canvas={{ width: 320, height: 240 }}
            audio={audio}
            onMessage={(data) => {
              if (data.type === 'audio-support') setSupport(data.setSinkId === true)
              if (data.type === 'audio-route') setRoute(readRoute(data))
              if (data.type === 'probe-playing') setResult('playing')
              if (data.type === 'error') setResult('failed')
            }}
          />
        </div>
      )}
    </>
  )
}

function MicMeter({ choice, enabled }: { choice: MicChoice; enabled: boolean }) {
  const { t } = usePrefs()
  const { level, error } = useMicLevel(choice, enabled)
  if (!enabled) return null
  if (error) return (
    <p className="row-hint" role="alert">
      {t(error === 'NotAllowedError' ? 'audio.namesDenied' : 'audio.levelError')}{' '}
      {inTauri && error === 'NotAllowedError' && <PrivacyLink />}
    </p>
  )
  return (
    <div className="level-row">
      <span className="row-note">{t('audio.level')}</span>
      <div className="meter" role="meter" aria-label={t('audio.level')} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}>
        <div className="meter-fill" style={{ transform: `scaleX(${level})` }} />
      </div>
    </div>
  )
}

function Help({ onSample }: { onSample: () => void }) {
  const { t } = usePrefs()
  const keys: [MessageKey, string[]][] = [
    ['help.next', ['→', t('key.space')]],
    ['help.previous', ['←']],
    ['help.black', ['B']],
    ['help.white', ['W']],
    ['help.goto', [t('key.digits'), t('key.return')]],
    ['help.presenterView', ['X']],
    ['help.key.switcher', ['S']],
    ['present.replay', ['R']],
    ['help.slideZoom', ['+', '−']],
    ['help.notesSize', [shortcut('+'), shortcut('−')]],
    ['help.decks', ['D']],
    ['help.end', ['Esc']],
    ['help.open', [shortcut('O')]],
    ['help.settings', [shortcut(',')]],
  ]
  return (
    <div className="help">
      <button type="button" className="link-button" onClick={onSample}>{t('shelf.sample')}</button>
      <h3>{t('help.shortcuts')}</h3>
      <dl className="shortcuts">
        {keys.map(([key, combo]) => (
          <div key={key} className="shortcut-row">
            <dt>{t(key)}</dt>
            <dd>
              {combo.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <h3>{t('help.makeDecks')}</h3>
      <p className="help-text"><WebsiteLink text={t('help.makeDecksBody')} /></p>
    </div>
  )
}

function WebsiteLink({ text }: { text?: string }) {
  const { t } = usePrefs()
  const [failed, setFailed] = useState(false)
  const domain = t('about.website')
  const [before, after] = (text ?? domain).split(domain)
  if (after === undefined) return text
  return (
    <>
      {before}
      <a className="website-link" href={website.home} target="_blank" rel="noopener noreferrer"
        onClick={(event) => {
          if (!inTauri) return
          event.preventDefault()
          setFailed(false)
          void openWebsite('home').catch(() => setFailed(true))
        }}>
        {domain}
      </a>
      {after}
      {failed && <span role="alert" className="website-error">{t('about.openFailed', { url: website.home })}</span>}
    </>
  )
}

function About() {
  const { t } = usePrefs()
  return (
    <div className="about">
      <img className="about-icon" src="/app-icon.svg" alt="" width={88} height={88} />
      <h2>{t('app.name')}</h2>
      <p className="about-version tabular">{t('about.version', { version: VERSION })}</p>
      <p>{t('about.description')}</p>
      <p className="about-fine">
        {t('about.license')} · <WebsiteLink />
      </p>
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="row">
      <span className="row-label">{label}</span>
      <div className="row-control">{children}</div>
    </div>
  )
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'on' : ''}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            const i = options.findIndex((x) => x.value === value)
            const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
            if (!step) return
            e.preventDefault()
            // Follow reading direction for right-to-left layouts.
            const dir = getComputedStyle(e.currentTarget).direction === 'rtl' ? -step : step
            onChange(options[(i + dir + options.length) % options.length].value)
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
