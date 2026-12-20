// Presenting a deck. This component owns the one source of truth for the show (step, blank
// screen, timer) and drives every place the deck appears:
// - one screen: the deck fills the window on black, with an auto-hiding control bar;
// - two screens: the deck plays full screen in the audience window and this window becomes the
//   presenter view (current and next step, notes, timer, step list);
// - rehearsal: the presenter view on a single screen, toggled with X.
// The deck runs in sandboxed frames and is driven only through the HPPT bridge (postMessage).
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { closeDeck, DeckOpenError, openDeck, openDeckSource, setFullscreen, type DeckHandle } from './native'
import { CENTER, clampPan, zoomStep, ZOOM } from './slideZoom'
import { NOTES_SIZE, usePrefs } from './prefs'
import { SlideSurface, type SlideDrag } from './SlideSurface'
import { sampleDeckHtml, SAMPLE_PATH } from './samples'
import { Menu, type MenuEntry } from './Menu'
import { copySkill } from './SkillHelp'
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EndIcon,
  MoonIcon,
  MoreIcon,
  GuideIcon,
  PauseIcon,
  PhoneIcon,
  PlayIcon,
  ResetIcon,
  SunIcon,
  SwapIcon,
  SidebarIcon,
} from './icons'
import { onRemoteCommand, publishRemote, RemoteError, startRemote, stopRemote, useRemoteStatus } from './remote'
import { RemotePanel } from './RemotePanel'
import { inTauri } from './native'
import { useStepPreviews } from './thumbs'
import type { MessageKey } from '@hppt/ui/i18n'
import { DeckFrame, DeckStage } from './DeckFrame'
import { DeckSwitcher, type SwitchableDeck } from './DeckSwitcher'
import {
  declaresMicrophone,
  findSaved,
  manifestHasMedia,
  readRoute,
  routed,
  SILENT_COPY,
  soundCopy,
  unlockDeviceNames,
  useAudioDevices,
  type RouteStatus,
} from './audio'
import { clock, elapsed, readDeck, readViewport, type Blank, type DeckMeta, type Timer, type Viewport } from './presentation'
import {
  closeAudience,
  cssSize,
  keepAwake,
  listScreens,
  onAudienceInput,
  onAudienceReady,
  onAudienceReport,
  placePresenter,
  planScreens,
  restorePresenter,
  sameScreen,
  sendAudienceState,
  openAudience,
  type ScreenPlan,
} from './screens'

export type { ShowStep } from './presentation'

interface Incoming {
  path: string
  handle: DeckHandle
  fixed: Viewport | null
  deck: DeckMeta | null
  ready: boolean
  audienceReady: boolean
}

const IDLE_MS = 2000
const READY_TIMEOUT_MS = 15000
const SCREEN_POLL_MS = 2000

const screenKey = (plan: ScreenPlan) => [plan.audience, plan.presenter].map((s) => `${s.name}@${s.x},${s.y}`).join('|')

export function Show({
  path,
  allowMic,
  password,
  onExit,
  onAdapt,
  onFail,
  decks = [],
  onSwitch,
  onAdd,
}: {
  path: string
  allowMic: boolean
  /** Decks that can be switched to without leaving the show. */
  decks?: SwitchableDeck[]
  /** Switches to another deck; receives the step the current deck ended on. */
  onAdd?: () => Promise<string | undefined>
  onSwitch?: (path: string, lastStep: number) => void
  /** Password of an encrypted package, entered by the user this session. */
  password?: string
  onExit: (lastStep: number, needsHelp: boolean) => void
  onAdapt: () => void
  onFail: (error: DeckOpenError) => void
}) {
  const { t, videoRetry, audienceScreen, presenterFullscreen, smooth3D, notesSize, setNotesSize, audioOutput, microphone: savedMic } = usePrefs()
  const microphone = allowMic ? savedMic : 'off'
  const [handle, setHandle] = useState<DeckHandle | null>(null)
  const [deck, setDeck] = useState<DeckMeta | null>(null)
  const [videoRequest, setVideoRequest] = useState(0)
  const [{ status: videoStatus, ticket }, setVideo] = useState({ status: 'idle', ticket: 0 })
  const reportVideo = useCallback((status = 'idle') => {
    setVideo((prev) => ({ status, ticket: status === 'blocked' ? prev.ticket + 1 : prev.ticket }))
  }, [])
  const [controlFailed, setControlFailed] = useState(false)
  const [index, setIndex] = useState(0)
  const [replay, setReplay] = useState(0)
  const lastMove = useRef(-Infinity)
  const [orbit, setOrbit] = useState<SlideDrag | null>(null)
  const [magnification, setMagnification] = useState({ percent: 100, pan: CENTER })
  const [blank, setBlank] = useState<Blank>('none')
  const [jump, setJump] = useState('')
  const [idle, setIdle] = useState(false)
  const [slow, setSlow] = useState(false)
  // Notices are queued so a later one never hides an earlier one.
  const [notices, setNotices] = useState<string[]>([])
  const notify = useCallback((text: string) => setNotices((q) => (q.includes(text) ? q : [...q, text])), [])
  const notice = notices[0] ?? null
  const [timer, setTimer] = useState<Timer>({ banked: 0, since: null })
  const [now, setNow] = useState(Date.now())
  const [activity, setActivity] = useState(0)
  const [fixed, setFixed] = useState<Viewport | null>(null)

  // Screens. `plan` is set while the deck plays in the audience window on another screen.
  const [plan, setPlan] = useState<ScreenPlan | null>(null)
  const [rehearse, setRehearse] = useState(false)
  const [offer, setOffer] = useState<ScreenPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [audienceViewport, setAudienceViewport] = useState<Viewport | null>(null)
  const [windowSize, setWindowSize] = useState({ width: window.innerWidth, height: window.innerHeight })
  const presenter = plan !== null || rehearse

  const indexRef = useRef(0)
  const blocked = useRef(new Set<string>())
  const hoverHud = useRef(false)
  const alive = useRef(true)
  const planRef = useRef(plan)
  planRef.current = plan
  const busyRef = useRef(busy)
  busyRef.current = busy
  const offerRef = useRef(offer)
  offerRef.current = offer
  const declined = useRef<string | null>(null)
  const preference = useRef(audienceScreen)
  preference.current = audienceScreen

  // Sound. Only one copy of the deck is ever heard: the audience window's with two screens,
  // otherwise the one on this screen. Previews and the presenter's copy are always silent.
  const { list: devices, refresh: refreshDevices } = useAudioDevices()
  const output = findSaved(audioOutput, devices.outputs, devices.labelled)
  const chosenMic = typeof microphone === 'object' ? microphone : null
  const micFound = findSaved(chosenMic, devices.inputs, devices.labelled)
  const [route, setRoute] = useState<RouteStatus | null>(null)
  const micRef = useRef(microphone)
  micRef.current = microphone
  const labelledRef = useRef(devices.labelled)
  labelledRef.current = devices.labelled

  /** Moves the show to two screens. Resolves to false (and stays on one screen) on failure. */
  const enterDual = useCallback(
    async (next: ScreenPlan): Promise<boolean> => {
      setBusy(true)
      try {
        await placePresenter(next.presenter, presenterFullscreen)
        if (!alive.current) return false
        setAudienceViewport(null)
        await openAudience(next.audience)
        if (!alive.current) return false
        setPlan(next)
        setRehearse(false)
        return true
      } catch {
        await closeAudience().catch(() => {})
        notify(t('present.audienceFailed'))
        return false
      } finally {
        setBusy(false)
      }
    },
    [notify, t, presenterFullscreen],
  )

  /** Back to one screen, on whichever screen this window is now, without losing the step. */
  const fallBack = useCallback(
    async (message: string) => {
      setBusy(true)
      setPlan(null)
      try {
        await closeAudience()
        const list = await listScreens()
        const here = list.current !== null ? list.screens[list.current] : list.screens[0]
        if (here && alive.current) await placePresenter(here, presenterFullscreen)
      } catch {
        // The window stays where it is; the show goes on.
      } finally {
        setBusy(false)
      }
      notify(message)
    },
    [notify, presenterFullscreen],
  )

  // Open the deck, choose screens, keep the computer awake; undo all of it when leaving.
  // The session: full screen, screen layout and keep-awake last for the whole show,
  // across deck switches. They are taken once the first deck opens.
  const entered = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (!entered.current) return
      void keepAwake(false)
      // The audience window leaves full screen before the main window (see screens.rs).
      void closeAudience()
        .catch(() => {})
        .then(() => restorePresenter())
        .catch(() => {})
        .then(() => setFullscreen(false))
    }
  }, [])

  // Only the first file starts a show. Changes to the shelf (including adding
  // a file mid-show) must never restart the active presentation.
  const initial = useRef({ path, password })
  const failed = useRef(onFail)
  failed.current = onFail
  const liveHandle = useRef<DeckHandle | null>(null)
  const pendingHandle = useRef<DeckHandle | null>(null)
  const request = useRef(0)
  const [incoming, setIncoming] = useState<Incoming | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const cancelSwitch = useCallback(() => {
    request.current++
    if (pendingHandle.current) void closeDeck(pendingHandle.current)
    pendingHandle.current = null
    setIncoming(null)
    setLoading(null)
    setSwitchError(null)
  }, [])

  useEffect(() => {
    // `active` belongs to this run of the effect; `alive` tells callbacks the show is still on.
    let active = true
    const { path, password } = initial.current
    const load = path === SAMPLE_PATH ? sampleDeckHtml(t.locale).then(openDeckSource) : openDeck(path, password)
    load.then(
      async (h) => {
        if (!active) return void closeDeck(h)
        // Never request capture for speaker routing alone.
        const needsNames = declaresMicrophone(h.manifest?.permissions)
        if (needsNames && micRef.current !== 'off' && !labelledRef.current) {
          if ((await unlockDeviceNames(micRef.current)) === 'granted') await refreshDevices()
          if (!active) return void closeDeck(h)
        }
        liveHandle.current = h
        setHandle(h)
        setFixed(readViewport(h.manifest?.viewport))
        if (h.missing.length) notify(t('present.missing', { count: h.missing.length }))
        if (entered.current) return
        entered.current = true
        void keepAwake(true)
        // Only take over the screen once the deck is known to open, so failures do not flash it.
        const screens = await planScreens(preference.current).catch(() => null)
        if (!active) return
        if (screens && (await enterDual(screens))) return
        if (!active) return
        await restorePresenter().catch(() => {})
        if (presenterFullscreen) void setFullscreen(true)
      },
      (e) => active && failed.current(e instanceof DeckOpenError ? e : new DeckOpenError('unknown', String(e))),
    )
    const slowTimer = setTimeout(() => setSlow(true), 800)
    return () => {
      active = false
      clearTimeout(slowTimer)
      request.current++
      if (pendingHandle.current) void closeDeck(pendingHandle.current)
      if (liveHandle.current) void closeDeck(liveHandle.current)
    }
  }, [])

  const goto = useCallback(
    (target: number, back = false) => {
      if (!deck) return
      const i = Math.max(0, Math.min(deck.steps.length - 1, Math.floor(target)))
      if (i === indexRef.current) return
      const time = performance.now()
      // Only a deliberate Previous action can request an entrance. Seek and rapid
      // navigation still snap to the target, including a click on an adjacent thumbnail.
      if (back && time - lastMove.current >= 350) setReplay((n) => n + 1)
      lastMove.current = time
      reportVideo()
      indexRef.current = i
      setOrbit(null)
      setMagnification(({ percent }) => ({ percent, pan: CENTER }))
      setIndex(i)
    },
    [deck, reportVideo],
  )

  // Reports from the copy of the deck that is heard (this window's, or the audience window's).
  const soundNoted = useRef(new Set<string>())
  const onSoundReport = useCallback((type: unknown, status: unknown) => {
    if (type === 'audio-route') {
      const r = readRoute({ status })
      if (r) setRoute(r)
    } else if (type === 'sound' || type === 'mic-request' || (type === 'mic' && (status === 'missing' || status === 'failed'))) {
      soundNoted.current.add(type === 'mic' ? `mic-${status}` : type)
      setSoundTick((n) => n + 1)
    }
  }, [])
  useEffect(() => reportVideo(), [plan, reportVideo])
  const videoBlocked = videoStatus === 'blocked' && blank === 'none'
  const videoTicket = videoBlocked ? ticket : 0
  const retryPlayback = () => {
    if (!videoBlocked || index !== indexRef.current || handle !== liveHandle.current) return
    setVideoRequest((count) => count + 1)
  }
  const videoError = videoStatus === 'error' && blank === 'none'
  const [soundTick, setSoundTick] = useState(0)
  useEffect(() => onAudienceReport((r) => {
    if (!planRef.current) return
    if (r.type === 'video') {
      if (r.src === liveHandle.current?.src && r.index === indexRef.current) reportVideo(r.status)
      return
    }
    if (r.type === 'prepared') {
      setIncoming((old) => old && old.handle.src === r.status ? { ...old, audienceReady: true } : old)
    } else onSoundReport(r.type, r.status)
  }), [onSoundReport, reportVideo])

  // Messages from the deck instance the presenter treats as the main one.
  const onDeckMessage = useCallback(
    (data: Record<string, unknown>) => {
      if (!planRef.current) {
        onSoundReport(data.type, data.status)
        if (data.type === 'video' && data.index === indexRef.current && typeof data.status === 'string') {
          reportVideo(data.status)
        }
      }
      if (data.type === 'ready') {
        setDeck((current) => current ?? readDeck(data))
        setTimer((tm) => (tm.since === null && tm.banked === 0 ? { banked: 0, since: Date.now() } : tm))
      } else if (data.type === 'shown' && data.ok === false) {
        setControlFailed(true)
        notify(t('present.controlFailed'))
      } else if (data.type === 'viewport') {
        setFixed((current) => current ?? readViewport(data))
      } else if (data.type === 'blocked' && typeof data.uri === 'string') {
        blocked.current.add(data.uri)
        // Report blocked requests once, after the first burst.
        if (blocked.current.size === 1) setTimeout(() => notify(t('present.blocked', { count: blocked.current.size })), 1000)
      }
    },
    [t, notify, onSoundReport, reportVideo],
  )

  // A bare HTML deck declares the microphone only once it runs: ask for access right away.
  const deckWantsMic = declaresMicrophone(deck?.permissions)
  useEffect(() => {
    if (!deckWantsMic || micRef.current === 'off' || labelledRef.current) return
    void unlockDeviceNames(micRef.current).then((r) => (r === 'granted' ? refreshDevices() : undefined))
  }, [deckWantsMic, refreshDevices])

  // A deck that never reports is shown as a single page rather than hanging.
  useEffect(() => {
    if (!handle || deck) return
    const timer = setTimeout(() => {
      setDeck({ protocol: 'single', title: '', steps: [{}], permissions: [] })
      setTimer((tm) => (tm.since === null && tm.banked === 0 ? { banked: 0, since: Date.now() } : tm))
    }, READY_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [handle, deck])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotices((q) => q.slice(1)), 5000)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    const onResize = () => setWindowSize({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Hide the cursor and control bar after a short idle period (single screen only).
  const wake = useCallback(() => {
    setIdle(false)
    setActivity((n) => n + 1)
  }, [])
  const [more, setMore] = useState<{ x: number; y: number } | null>(null)
  const keyboardMenu = useRef(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const closeMore = useCallback(() => {
    setMore(null)
    if (keyboardMenu.current) moreButton.current?.focus({ preventScroll: true })
  }, [])
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const closeSwitcher = () => {
    cancelSwitch()
    setSwitcherOpen(false)
  }
  const toggleSwitcher = () => {
    if (switcherOpen) closeSwitcher()
    else {
      setRemoteOpen(false)
      setSwitcherOpen(true)
    }
  }
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const remote = useRemoteStatus()
  const phoneControlsOutput = !presenter && remote.status.phones > 0
  useEffect(() => {
    if (remoteOpen || switcherOpen || presenter) return
    const timer = setTimeout(() => !hoverHud.current && setIdle(true), IDLE_MS)
    return () => clearTimeout(timer)
  }, [activity, remoteOpen, switcherOpen, presenter])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  // Watch the screens: recover when the audience screen goes away, offer a screen that appears.
  useEffect(() => {
    if (!handle || !inTauri) return
    let running = false
    const check = async () => {
      if (running || busyRef.current) return
      running = true
      try {
        const list = await listScreens()
        const current = planRef.current
        if (!alive.current || busyRef.current) return
        if (current) {
          const there = (s: typeof current.audience) => list.screens.some((x) => sameScreen(x, s))
          if (!list.audience || list.screens.length < 2 || !there(current.audience) || !there(current.presenter)) {
            await fallBack(t('present.screenLost'))
          }
        } else if (list.screens.length < 2) {
          declined.current = null
          if (offerRef.current) setOffer(null)
        } else if (!offerRef.current) {
          const next = await planScreens(preference.current)
          if (next && alive.current && !planRef.current && screenKey(next) !== declined.current) setOffer(next)
        }
      } catch {
        // Try again on the next tick.
      } finally {
        running = false
      }
    }
    const timer = setInterval(() => void check(), SCREEN_POLL_MS)
    return () => clearInterval(timer)
  }, [handle, fallBack, t])

  const needsHelp = deck?.protocol === 'single' || controlFailed
  const exit = useCallback(() => onExit(indexRef.current, needsHelp), [onExit, needsHelp])

  const next = useCallback(() => (blank !== 'none' ? setBlank('none') : goto(indexRef.current + 1)), [blank, goto])
  const previous = useCallback(() => (blank !== 'none' ? setBlank('none') : goto(indexRef.current - 1, true)), [blank, goto])
  const canReplay = !!deck && deck.protocol !== 'single' && blank === 'none'
  const replayStep = () => {
    if (canReplay) {
      setOrbit(null)
      setReplay((n) => n + 1)
    }
  }
  const toggleBlank = useCallback((mode: 'black' | 'white') => setBlank((b) => (b === mode ? 'none' : mode)), [])

  const changeZoom = useCallback((direction: number) => {
    wake()
    setMagnification((old) => {
      const percent = zoomStep(old.percent, direction)
      return { percent, pan: clampPan(old.pan, percent) }
    })
  }, [wake])
  const panSlide = useCallback((drag: SlideDrag) => {
    if (drag.step !== indexRef.current || !Number.isFinite(drag.x) || !Number.isFinite(drag.y)) return
    setMagnification(({ percent }) => ({ percent, pan: clampPan(drag, percent) }))
  }, [])

  /** Every key, from this window or forwarded from the audience window. Returns whether it was used. */
  const handleKey = (key: string): boolean => {
    if (more) {
      closeMore()
      if (key === 'Escape') return true
    }
    if ((key === 's' || key === 'S') && onSwitch) toggleSwitcher()
    else if (key === '+' || key === '=') changeZoom(1)
    else if (key === '-' || key === '_') changeZoom(-1)
    else if (key === 'zoomReset') changeZoom(0)
    else if (/^[0-9]$/.test(key)) setJump((j) => (j + key).slice(0, 4))
    else if (key === 'Backspace' && jump) setJump((j) => j.slice(0, -1))
    else if (key === 'Enter' && jump) {
      goto(Number(jump) - 1)
      setJump('')
      setBlank('none')
    } else if (key === 'Escape') {
      if (remoteOpen) setRemoteOpen(false)
      else if (switcherOpen) closeSwitcher()
      else if (jump) setJump('')
      else if (blank !== 'none') setBlank('none')
      else exit()
    } else if (videoBlocked && (key === ' ' || key === 'Enter' || key === 'click')) retryPlayback()
    else if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n', 'N', 'click'].includes(key)) next()
    else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p', 'P', 'contextmenu'].includes(key)) previous()
    else if (key === 'r' || key === 'R') replayStep()
    else if (key === 'Home') goto(0)
    else if (key === 'End') goto(Number.MAX_SAFE_INTEGER)
    else if (key === 'b' || key === 'B' || key === '.') toggleBlank('black')
    else if (key === 'w' || key === 'W' || key === ',') toggleBlank('white')
    // Presenter view on this screen, for rehearsing. With two screens it is always on.
    else if ((key === 'x' || key === 'X') && !plan) setRehearse((r) => !r)
    else return false
    return true
  }
  const keys = useRef(handleKey)
  keys.current = handleKey

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) && e.key !== 'Escape') return
      if ((e.key === ' ' || e.key === 'Enter') && e.target instanceof HTMLButtonElement && !jump) return
      if (e.metaKey || e.ctrlKey) {
        // Keep the established notes shortcuts when speaker notes are visible.
        const sizes: Record<string, number> = { '=': 1, '+': 1, '-': -1, _: -1 }
        if (e.key in sizes || e.key === '0') {
          e.preventDefault()
          if (presenter) setNotesSize(e.key === '0' ? NOTES_SIZE.default : notesSize + sizes[e.key] * NOTES_SIZE.step)
          else changeZoom(sizes[e.key] ?? 0)
        }
        return
      }
      if (e.altKey || (e.repeat && e.key.toLowerCase() === 'r')) return
      if (keys.current(e.key)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [notesSize, setNotesSize, jump, presenter, changeZoom])

  // The audience window forwards its keys and clicks; it asks for the state when it opens.
  useEffect(() => onAudienceInput(({ key, drag }) => {
    if (key === 'pan' && drag) panSlide(drag)
    else if (key !== 'orbit') keys.current(key)
    else if (path === SAMPLE_PATH && drag?.step === indexRef.current && Number.isFinite(drag.x) && Number.isFinite(drag.y)) {
      setOrbit(drag)
    }
  }), [path, panSlide])
  useEffect(() => onAudienceReady(setAudienceViewport), [])

  // Phone remote: commands arrive already checked against the step the phone saw.
  const commands = useRef({ next, previous, goto, retryPlayback, videoTicket })
  commands.current = { next, previous, goto, retryPlayback, videoTicket }
  useEffect(
    () =>
      onRemoteCommand((c) => {
        // Native events otherwise run at React's default (non-input) priority.
        flushSync(() => {
          if (c.op === 'play') {
            if (c.from === indexRef.current && c.video === commands.current.videoTicket) commands.current.retryPlayback()
            return
          }
          wake()
          if (c.op === 'next') commands.current.next()
          else if (c.op === 'prev') commands.current.previous()
          else if (c.op === 'goto') {
            setBlank('none')
            commands.current.goto(c.index)
          } else if (c.op === 'black' || c.op === 'white') {
            const mode = c.op
            setBlank((b) => (b === mode ? 'none' : mode))
          }
        })
      }),
    [wake],
  )
  // The remote is only reachable while presenting.
  useEffect(() => () => void stopRemote(), [])

  const total = deck?.steps.length ?? 0
  const step = deck?.steps[index]
  const pages = deck ? Math.max(...deck.steps.map((s, i) => s.page ?? i + 1)) : 0
  useEffect(() => {
    if (deck?.protocol === 'single') notify(t('present.single'))
    if (deck?.protocol === 'auto') notify(t('present.auto', { pages, steps: deck.steps.length }))
  }, [deck, pages, notify, t])
  const offerSkill = notice === t('present.single') || notice === t('present.controlFailed')
  const copyRepair = async () => {
    if (!(await copySkill(t, 'adapt'))) return onAdapt()
    setNotices((q) => [t('skill.copied'), ...q.slice(1)])
  }
  const page = step?.page ?? index + 1
  const title = deck?.title || t('present.deck')
  const elapsedMs = elapsed(timer, now)

  const micDeclared = declaresMicrophone(handle?.manifest?.permissions, deck?.permissions)
  const outputLost = output.presence === 'missing'
  const micLost = micDeclared && micFound.presence === 'missing'
  const soundAudio = soundCopy(audioOutput, microphone, { muted: outputLost || blank === 'black', micDeclared })
  const stageAudio = plan ? SILENT_COPY : soundAudio
  const outputName = audioOutput?.label || devices.defaultOutput || t('audio.systemDefault')
  const defaultName = devices.defaultOutput || t('audio.systemDefault')
  /** The output the audience actually hears, said plainly. */
  const heardOn = outputLost
    ? t('audio.mutedLost', { name: outputName })
    : !audioOutput || routed(route)
      ? outputName
      : t('audio.fallbackName', { name: defaultName, chosen: audioOutput.label })
  const micName =
    microphone === 'off'
      ? t('audio.micOffShort')
      : chosenMic
        ? chosenMic.label
        : devices.defaultInput || t('audio.systemDefaultMic')

  // One line on start for decks with sound or a microphone: which devices are in use.
  const announced = useRef<string | null>(null)
  useEffect(() => {
    if (!deck || route === null || announced.current === path) return
    const media = manifestHasMedia(handle?.manifest ?? null)
    if (!media && !micDeclared) return
    announced.current = path
    soundNoted.current.add('announced')
    notify(micDeclared ? t('audio.preshowMic', { output: heardOn, mic: micName }) : t('audio.preshow', { output: heardOn }))
  }, [deck, route, path, handle, micDeclared, heardOn, micName, notify, t])

  // The deck made a sound we cannot place on the chosen output: say where it really goes.
  useEffect(() => {
    const noted = soundNoted.current
    if (noted.has('sound') && !noted.has('told-fallback') && !noted.has('announced') && audioOutput && route && !routed(route)) {
      noted.add('told-fallback')
      notify(t('audio.routeFallback', { name: defaultName, chosen: audioOutput.label }))
    }
    if (noted.has('mic-request') && !noted.has('told-undeclared') && deck && !micDeclared) {
      noted.add('told-undeclared')
      notify(t('audio.micUndeclared'))
    }
    if (noted.has('mic-failed') && !noted.has('told-mic-failed')) {
      noted.add('told-mic-failed')
      notify(t('audio.levelError'))
    }
    if (noted.has('mic-missing') && !noted.has('told-mic-missing')) {
      noted.add('told-mic-missing')
      notify(t('audio.micLost', { name: chosenMic?.label ?? micName }))
    }
  }, [soundTick, route, audioOutput, deck, micDeclared, defaultName, chosenMic, micName, notify, t])

  // Devices unplugged during the show: mute rather than let sound jump to another speaker,
  // and never switch to another microphone. Both recover by themselves when the device returns.
  const lostBefore = useRef({ output: false, mic: false })
  useEffect(() => {
    if (!handle) return
    const was = lostBefore.current
    if (outputLost !== was.output) {
      notify(t(outputLost ? 'audio.outputLost' : 'audio.outputBack', { name: outputName }))
    }
    if (micLost !== was.mic) {
      notify(t(micLost ? 'audio.micLost' : 'audio.micBack', { name: chosenMic?.label ?? '' }))
    }
    lostBefore.current = { output: outputLost, mic: micLost }
  }, [handle, outputLost, micLost, outputName, chosenMic, notify, t])

  // Tell paired phones what is on screen. Phones run the clock themselves.
  useEffect(() => {
    if (!deck || !remote.status.running) return
    void publishRemote({
      title: deck.title,
      step: index,
      total,
      page,
      pages,
      note: step?.note ?? '',
      nextTitle: deck.steps[index + 1]?.title ?? '',
      elapsedMs: elapsed(timer, Date.now()),
      paused: timer.since === null,
      video: videoTicket,
      blank,
    })
  }, [deck, index, total, page, pages, step, blank, videoTicket, timer, remote.status.running, remote.status.phones])

  const position = path === SAMPLE_PATH && blank === 'none' ? orbit ?? { x: 0, y: 0, step: index } : undefined
  const { percent } = magnification
  const zoom = fixed ? magnification : { percent }
  const canPan = fixed && percent > 100 && blank === 'none'
  // Keep the audience window in step with this one.
  useEffect(() => {
    if (!plan || !handle) return
    void sendAudienceState({
      src: handle.src ?? null, title, fixed, zoom, index, replay, smooth3D, blank, audio: soundAudio, orbit: position, videoRetry, videoRequest,
      incoming: incoming?.handle.src ? { src: incoming.handle.src, fixed: incoming.fixed } : undefined,
    })
  }, [plan, handle, title, fixed, magnification, videoRetry, videoRequest, index, replay, smooth3D, blank, orbit, audienceViewport, incoming?.handle.src, incoming?.fixed, JSON.stringify(soundAudio)])

  const startPhoneRemote = async () => {
    setRemoteError(null)
    try {
      await startRemote()
      remote.refresh()
    } catch (e) {
      setRemoteError(e instanceof RemoteError ? e.code : 'bind_failed')
    }
  }

  const swap = () => {
    if (!plan || busy) return
    const swapped = { audience: plan.presenter, presenter: plan.audience }
    setBusy(true)
    void closeAudience()
      .catch(() => {})
      .then(() => enterDual(swapped))
      .then((ok) => {
        if (!ok) void fallBack(t('present.audienceFailed'))
      })
  }

  const acceptOffer = () => {
    if (!offer) return
    setOffer(null)
    void enterDual(offer)
  }
  const declineOffer = () => {
    if (offer) declined.current = screenKey(offer)
    setOffer(null)
  }

  // The deck is laid out at the audience screen's size everywhere it appears (spec §2.2).
  const audienceSize: Viewport = plan ? audienceViewport ?? cssSize(plan.audience) : windowSize
  const canvas = fixed ?? (presenter ? audienceSize : null)
  const nextIndex = total ? Math.min(index + 1, total - 1) : 0
  const atEnd = total > 0 && index >= total - 1

  const switchFailed = (e: unknown) => {
    cancelSwitch()
    const key = e instanceof DeckOpenError ? `error.${e.code}` as MessageKey : 'error.unknown'
    setSwitchError(t(key) === key ? t('error.unknown') : t(key))
  }
  const switchTo = async (next: SwitchableDeck) => {
    if (loading || !deck || next.path === path || next.needsPassword) return
    const id = ++request.current
    setSwitchError(null)
    setLoading(next.path)
    try {
      const h = next.path === SAMPLE_PATH ? await sampleDeckHtml(t.locale).then(openDeckSource) : await openDeck(next.path, next.password)
      if (id !== request.current) return void closeDeck(h)
      pendingHandle.current = h
      setIncoming({ path: next.path, handle: h, fixed: readViewport(h.manifest?.viewport),
        deck: null, ready: false, audienceReady: false })
    } catch (e) {
      if (id === request.current) switchFailed(e)
    }
  }

  useEffect(() => {
    if (!loading) return
    const timer = setTimeout(() => {
      cancelSwitch()
      setSwitchError(t('error.unknown'))
    }, READY_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [loading, cancelSwitch, t])

  useEffect(() => {
    if (!incoming?.ready || !incoming.deck || (plan && !incoming.audienceReady) || busy) return
    if (pendingHandle.current !== incoming.handle) return
    const previous = liveHandle.current
    reportVideo()
    liveHandle.current = incoming.handle
    pendingHandle.current = null
    onSwitch?.(incoming.path, indexRef.current)
    indexRef.current = 0
    lastMove.current = -Infinity
    setOrbit(null)
    setMagnification({ percent: 100, pan: CENTER })
    setIndex(0)
    setJump('')
    setRoute(null)
    setControlFailed(false)
    blocked.current.clear()
    soundNoted.current.clear()
    announced.current = null
    setHandle(incoming.handle)
    setFixed(incoming.fixed)
    setDeck(incoming.deck)
    setNotices(incoming.handle.missing.length ? [t('present.missing', { count: incoming.handle.missing.length })] : [])
    setSwitcherOpen(false)
    setIncoming(null)
    setLoading(null)
    if (previous) void closeDeck(previous)
  }, [incoming, plan, busy, onSwitch, t])

  const switchable = initial.current.path === SAMPLE_PATH
    ? [{ path: SAMPLE_PATH, name: t('shelf.sampleName'), needsPassword: false }, ...decks]
    : decks
  const actions: MenuEntry[] = [
    { label: t(blank === 'black' ? 'presenter.restore' : 'present.black'), icon: <MoonIcon />, hint: 'B', run: () => toggleBlank('black') },
    { label: t(blank === 'white' ? 'presenter.restore' : 'present.white'), icon: <SunIcon />, hint: 'W', run: () => toggleBlank('white') },
    'separator',
    { label: t('presenter.reset'), icon: <ResetIcon />, run: () => setTimer((tm) => ({ banked: 0, since: tm.since === null ? null : Date.now() })) },
  ]
  if (plan) actions.push({ label: t('presenter.swap'), icon: <SwapIcon />, disabled: busy, run: swap })
  if (needsHelp || deck?.protocol === 'auto') {
    actions.push('separator', { label: t('skill.copyAdapt'), icon: <GuideIcon />, run: copyRepair })
  }

  const replayLabel = `${t('present.replay')} (R)`
  const replayButton = (
    <PvButton label={replayLabel} onClick={replayStep} disabled={!canReplay}>
      <ResetIcon />
    </PvButton>
  )
  const zoomControls = (
    <div className="slide-zoom" role="group" aria-label={t('help.slideZoom')}>
      <PvButton label={t('present.zoomOut')} disabled={percent <= ZOOM.min} onClick={() => changeZoom(-1)}>
        <span aria-hidden>−</span>
      </PvButton>
      <button className="hud-button zoom-value tabular" onMouseDown={keepFocus} onClick={() => changeZoom(0)}
        title={t('present.zoomReset')} aria-label={`${percent}% · ${t('present.zoomReset')}`}>
        {percent}%
      </button>
      <PvButton label={t(fixed ? 'present.zoomInFixed' : 'present.zoomIn')} disabled={percent >= ZOOM.max} onClick={() => changeZoom(1)}>
        <span aria-hidden>+</span>
      </PvButton>
    </div>
  )

  const decksButton = onSwitch && (
    <button
      className={'hud-button' + (switcherOpen ? ' on' : '')}
      onClick={toggleSwitcher}
      onMouseDown={keepFocus}
      aria-label={t('switcher.title')}
      aria-expanded={switcherOpen}
      title={`${t('switcher.title')} (S)`}
    >
      <SidebarIcon size={presenter ? 22 : 20} />
      {presenter && <span className="pv-button-label">{t('switcher.title')}</span>}
    </button>
  )

  const remoteButton = inTauri && (
    <button
      className={'hud-button' + (remoteOpen ? ' on' : '')}
      onClick={() => setRemoteOpen((o) => !o)}
      onMouseDown={keepFocus}
      aria-label={t('remote.title')}
      aria-expanded={remoteOpen}
      title={t('remote.title')}
    >
      <PhoneIcon size={presenter ? 22 : 20} />
      {presenter && <span className="pv-button-label">{t('remote.title')}</span>}
      {remote.status.phones > 0 && <span className="hud-dot" aria-hidden />}
    </button>
  )

  return (
    <div
      className={
        'show' +
        (inTauri && !presenterFullscreen ? ' windowed' : '') +
        (presenter ? ' presenter' : '') +
        (switcherOpen ? ' with-decks' : '') +
        (idle && !presenter ? ' idle' : '') +
        (handle || slow ? ' visible' : '')
      }
      onMouseMove={presenter ? undefined : wake}
    >
      {presenter && (
        <header className="pv-bar" data-tauri-drag-region>
          <div className="pv-group pv-start" data-tauri-drag-region>
            {decksButton}
          </div>
          <div className="pv-group pv-timing" data-tauri-drag-region>
            <span className={'pv-timer tabular' + (timer.since === null && deck ? ' paused' : '')} title={t('present.elapsed')}>
              <span className={elapsedMs >= 3600000 ? 'hours' : undefined}>{clock(elapsedMs)}</span>
            </span>
            <PvButton
              label={timer.since === null ? t('presenter.resume') : t('presenter.pause')}
              onClick={() =>
                setTimer((tm) =>
                  tm.since === null ? { ...tm, since: Date.now() } : { banked: elapsed(tm, Date.now()), since: null },
                )
              }
            >
              {timer.since === null ? <PlayIcon size={22} /> : <PauseIcon size={22} />}
            </PvButton>
            <span className="pv-clock tabular" title={t('presenter.clock')}>
              {new Intl.DateTimeFormat(t.locale, { hour: 'numeric', minute: '2-digit' }).format(now)}
            </span>
          </div>
          <div className="pv-group pv-end" data-tauri-drag-region>
            {remoteButton}
            <button
              ref={moreButton}
              className={'hud-button' + (more ? ' on' : '')}
              aria-haspopup="menu"
              aria-expanded={!!more}
              aria-label={t('presenter.more')}
              title={t('presenter.more')}
              onMouseDown={keepFocus}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                setRemoteOpen(false)
                keyboardMenu.current = e.detail === 0
                setMore({ x: rect.right, y: rect.bottom + 8 })
              }}
            >
              <MoreIcon size={24} />
            </button>
            <button className="pv-end-button" onClick={exit} onMouseDown={keepFocus} title={`${t('present.end')} (Esc)`}>
              <EndIcon fill="currentColor" stroke="none" />
              {t('presenter.endShort')}
            </button>
          </div>
        </header>
      )}
      {presenter && more && (
        <div className="pv-menu-layer">
          <Menu x={more.x} y={more.y} items={actions} label={t('presenter.more')} onClose={closeMore} />
        </div>
      )}

      {/* The same element in every layout, so switching layouts never reloads the deck. */}
      <div className="show-stage">
        {presenter && (
          <div className="pv-heading">
            <h2 className="pv-label">{t(rehearse ? 'presenter.rehearsal' : 'presenter.current')}</h2>
            <span className="pv-title">{step?.title || title}</span>
            {deck && <span className="pv-page tabular">{t('present.page', { page, pages })}</span>}
            {zoomControls}
          </div>
        )}
        <DeckStage
          stageKey={handle?.src ?? path}
          incoming={incoming ? {
            key: incoming.handle.src ?? incoming.path,
            src: incoming.handle.src,
            srcdoc: incoming.handle.srcdoc,
            canvas: incoming.fixed ?? (presenter ? audienceSize : null),
            onMessage: (data) => {
              if (data.type === 'ready') {
                setIncoming((old) => old?.handle === incoming.handle ? { ...old, deck: readDeck(data) } : old)
              } else if (data.type === 'viewport') {
                setIncoming((old) => old?.handle === incoming.handle ? { ...old, fixed: old.fixed ?? readViewport(data) } : old)
              }
            },
            onPrepared: () => setIncoming((old) => old?.handle === incoming.handle ? { ...old, ready: true } : old),
          } : undefined}
          src={handle?.src}
          srcdoc={handle?.srcdoc}
          title={title}
          index={index}
          replay={replay}
          renderMode={plan ? 'monitor' : smooth3D ? 'smooth' : undefined}
          canvas={canvas}
          zoom={zoom}
          videoOutput={phoneControlsOutput}
          videoRetry={videoRetry}
          videoRequest={videoRequest}
          videoClicks={!plan && blank === 'none'}
          audio={stageAudio}
          orbit={position}
          rounded={presenter}
          onMessage={onDeckMessage}
          // In the presenter view the veil covers only the slide; on its own screen it covers everything.
          cover={presenter ? <div className={'show-blank ' + blank} /> : undefined}
        >
          <SlideSurface
            position={canPan ? { ...magnification.pan, step: index } : position}
            panAspect={canPan ? fixed.width / fixed.height : undefined}
            onDrag={canPan ? panSlide : setOrbit} next={videoBlocked ? retryPlayback : next} previous={previous}
          />
          {!presenter && <div className={'show-blank ' + blank} />}
          {presenter && blank !== 'none' && (
            <span className="pv-blanked">{t(blank === 'black' ? 'presenter.blankedBlack' : 'presenter.blankedWhite')}</span>
          )}
        </DeckStage>
        {presenter && (
          <div className="pv-navigation">
            {replayButton}
            <button className="pv-move" onClick={previous} onMouseDown={keepFocus}
              aria-label={t('present.previous')} title={t('present.previous')} disabled={!deck || (index === 0 && blank === 'none')}>
              <ChevronLeftIcon size={30} />
            </button>
            <span className="pv-count tabular" aria-live="polite">
              {total ? t('presenter.progress', { step: index + 1, total }) : '–'}
            </span>
            <button className="pv-move primary" onClick={next} onMouseDown={keepFocus}
              aria-label={t(blank === 'none' ? 'present.next' : 'presenter.restore')}
              title={t(blank === 'none' ? 'present.next' : 'presenter.restore')} disabled={!deck || (atEnd && blank === 'none')}>
              <ChevronRightIcon size={30} />
            </button>
          </div>
        )}
      </div>

      {presenter && (
        <aside className="pv-side">
          <section className="pv-next" aria-label={t('presenter.next')}>
            <div className="pv-heading">
              <h2 className="pv-label">{t('presenter.next')}</h2>
              {!atEnd && <span className="pv-title">{deck?.steps[nextIndex]?.title}</span>}
            </div>
            <div className="pv-next-frame" style={canvas ? { aspectRatio: `${canvas.width} / ${canvas.height}` } : undefined}>
              {atEnd ? <div className="pv-end-card">{t('presenter.endOfDeck')}</div> : handle && (
                <DeckFrame src={handle.src} srcdoc={handle.srcdoc} title={t('presenter.next')} index={nextIndex}
                  canvas={canvas} zoom={fixed ? { percent, pan: CENTER } : zoom} preview />
              )}
            </div>
          </section>
          <section className="pv-notes" aria-label={t('presenter.notes')}>
            <div className="pv-notes-head">
              <h2 className="pv-label">{t('presenter.notes')}</h2>
              <PvButton label={t('presenter.notesSmaller')} small onClick={() => setNotesSize(notesSize - NOTES_SIZE.step)}>
                <span className="pv-aa small">A</span>
              </PvButton>
              <PvButton label={t('presenter.notesLarger')} small onClick={() => setNotesSize(notesSize + NOTES_SIZE.step)}>
                <span className="pv-aa">A</span>
              </PvButton>
            </div>
            <div className="pv-notes-body" style={{ fontSize: notesSize }}>
              {step?.note ? step.note : <span className="pv-empty">{t('presenter.noNotes')}</span>}
            </div>
          </section>
        </aside>
      )}

      {presenter && deck && handle && (
        <StepStrip
          key={handle.id ?? path}
          handle={handle}
          canvas={canvas ?? audienceSize}
          steps={deck.steps.map((s, i) => s.title || t('presenter.step', { step: i + 1 }))}
          index={index}
          label={t('presenter.steps')}
          onPick={(i) => {
            setBlank('none')
            goto(i)
          }}
        />
      )}

      {!deck && !handle && slow && <div className="show-loading">{t('present.loading')}</div>}

      {jump && (
        <div className="show-jump tabular" role="status">
          {t('present.goto', { step: Number(jump) })}
        </div>
      )}

      {videoBlocked && !phoneControlsOutput && (
        <div className="show-notice show-offer video-recovery" role="status">
          <span>{t(plan ? 'present.projectorBlocked' : 'present.videoBlocked')}</span>
          <button className="offer-button primary" onClick={retryPlayback} onMouseDown={keepFocus}>
            {t('present.playVideo')}
          </button>
        </div>
      )}
      {videoError && <div className="show-notice" role="status">{t('present.videoError')}</div>}
      {notice && !videoBlocked && !videoError && (
        <div className={'show-notice' + (offerSkill ? ' show-offer skill-offer' : '')} role="status" key={notice}>
          <span>{notice}</span>
          {offerSkill && (
            <button className="offer-button primary" onClick={copyRepair} onMouseDown={keepFocus}>
              {t('skill.copyAdapt')}
            </button>
          )}
        </div>
      )}

      {offer && !notice && !videoBlocked && !videoError && (
        <div className="show-notice show-offer" role="status">
          <span>{t('present.screenFound', { name: offer.audience.name || t('screen.unnamed') })}</span>
          <button className="offer-button primary" onClick={acceptOffer} onMouseDown={keepFocus}>
            {t('present.useScreen')}
          </button>
          <button className="offer-button" onClick={declineOffer} onMouseDown={keepFocus}>
            {t('present.notNow')}
          </button>
        </div>
      )}

      {switcherOpen && (
        <DeckSwitcher decks={switchable} current={path} loading={loading} error={switchError}
          onSwitch={switchTo} onClose={closeSwitcher} onCancel={cancelSwitch}
          onAdd={inTauri && onAdd ? async () => {
            setSwitchError(null)
            try { return await onAdd() } catch (e) { switchFailed(e) }
          } : undefined} />
      )}

      {(remoteOpen || remote.status.running) && (
        <div hidden={!remoteOpen} className={'show-remote' + (presenter ? ' docked' : '')} onMouseDown={(e) => e.stopPropagation()}>
          <RemotePanel
            status={remote.status}
            onClose={() => setRemoteOpen(false)}
            error={remoteError}
            onStart={() => void startPhoneRemote()}
            onStop={() => {
              void stopRemote().then(remote.refresh)
            }}
          />
        </div>
      )}

      {!presenter && (
        <div
          className="show-hud"
          onMouseEnter={() => (hoverHud.current = true)}
          onMouseLeave={() => (hoverHud.current = false)}
        >
          <button className="hud-button" onClick={previous} aria-label={t('present.previous')} title={t('present.previous')}>
            <ChevronLeftIcon />
          </button>
          <span className="hud-count tabular" aria-live="polite">
            {total ? t('present.counter', { current: index + 1, total }) : '–'}
            {deck && pages > 1 && pages !== total && <span className="hud-sub">{t('present.page', { page, pages })}</span>}
          </span>
          {videoBlocked && phoneControlsOutput && (
            <button className="hud-button" onClick={retryPlayback} aria-label={t('present.playVideo')} title={t('present.playVideo')}>
              <PlayIcon />
            </button>
          )}
          <button className="hud-button" onClick={next} aria-label={t('present.next')} title={t('present.next')}>
            <ChevronRightIcon />
          </button>
          {replayButton}
          <span className="hud-sep" />
          {zoomControls}
          <span className="hud-sep" />
          <span className="hud-time tabular" title={t('present.elapsed')}>
            {clock(elapsedMs)}
          </span>
          <span className="hud-sep" />
          {decksButton}
          {remoteButton}
          <button
            className={'hud-button' + (blank === 'black' ? ' on' : '')}
            onClick={() => toggleBlank('black')}
            aria-label={t('present.black')}
            title={`${t('present.black')} (B)`}
          >
            <MoonIcon />
          </button>
          <button className="hud-button" onClick={exit} aria-label={t('present.end')} title={`${t('present.end')} (Esc)`}>
            <EndIcon />
          </button>
        </div>
      )}
    </div>
  )
}

/** Clicking a control must not move keyboard focus to it: Space and Enter belong to the show. */
const keepFocus = (e: MouseEvent) => e.preventDefault()

function PvButton({
  label,
  on = false,
  small = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string
  on?: boolean
  small?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      className={'hud-button' + (on ? ' on' : '') + (small ? ' small' : '')}
      onClick={onClick}
      onMouseDown={keepFocus}
      disabled={disabled}
      aria-label={label}
      aria-pressed={on || undefined}
      title={label}
    >
      {children}
    </button>
  )
}

function StepStrip({
  handle,
  canvas,
  steps,
  index,
  label,
  onPick,
}: {
  handle: DeckHandle
  canvas: Viewport
  steps: string[]
  index: number
  label: string
  onPick: (index: number) => void
}) {
  const listRef = useRef<HTMLOListElement>(null)
  const { pictures, visible } = useStepPreviews(listRef, handle.id, steps.length, index)
  const lastIndex = useRef(index)
  useEffect(() => {
    const item = listRef.current?.children[index] as HTMLElement | undefined
    const animate = Math.abs(index - lastIndex.current) === 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches
    item?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: animate ? 'smooth' : 'auto' })
    lastIndex.current = index
  }, [index])
  return (
    <nav className="pv-strip" aria-label={label}>
      <ol ref={listRef}>
        {steps.map((text, i) => (
          <li key={i} data-step={i}>
            <button
              className={'pv-step' + (i === index ? ' on' : '') + (i < index ? ' done' : '')}
              aria-current={i === index ? 'step' : undefined}
              onClick={() => onPick(i)}
              onMouseDown={keepFocus}
              title={text}
            >
              <span className="pv-step-thumb" aria-hidden="true" inert>
                {pictures.get(i) ? (
                  <img src={pictures.get(i)!} alt="" />
                ) : visible.has(i) ? (
                  <DeckFrame srcdoc={handle.srcdoc} title={text} index={i} canvas={canvas} preview rounded={false} />
                ) : (
                  <span className="pv-placeholder tabular">{i + 1}</span>
                )}
              </span>
              <span className="pv-step-caption">
                <span className="pv-step-n tabular">{i + 1}</span>
                <span className="pv-step-title">{text}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  )
}
