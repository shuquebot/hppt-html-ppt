// Displays, the audience window and keep-awake (see src-tauri/src/screens.rs and power.rs),
// plus the events that keep the audience window in step with the presenter.
// Every function is a no-op outside Tauri, so the interface still runs in a plain browser.
import { inTauri } from './native'
import type { SlideDrag } from './SlideSurface'
import type { Viewport } from './presentation'
import type { SlideZoom } from './slideZoom'
import type { DeckAudio } from './audio'

/** A connected display. Position and size are physical pixels. */
export interface Screen {
  name: string
  x: number
  y: number
  width: number
  height: number
  scale: number
}

export interface ScreenPlan {
  audience: Screen
  presenter: Screen
}

export interface ScreenList {
  screens: Screen[]
  /** Index of the screen the main window is on. */
  current: number | null
  /** Whether the audience window is open. */
  audience: boolean
}

export const AUDIENCE_LABEL = 'audience'

/** This window shows the deck to the audience (second screen), driven by the presenter. */
export function isAudienceWindow(): boolean {
  if (new URLSearchParams(location.search).get('view') === 'audience') return true
  if (!inTauri) return false
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
    .__TAURI_INTERNALS__
  return internals?.metadata?.currentWindow?.label === AUDIENCE_LABEL
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(command, args)
}

// Window moves are applied one at a time, in the order they were asked for.
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task)
  queue = run.catch(() => {})
  return run
}

export function sameScreen(a: Screen, b: Screen): boolean {
  return a.name === b.name && a.x === b.x && a.y === b.y
}

/** Size in CSS pixels, which is what the deck is laid out at. */
export function cssSize(screen: Screen): { width: number; height: number } {
  const scale = screen.scale > 0 ? screen.scale : 1
  return { width: Math.round(screen.width / scale), height: Math.round(screen.height / scale) }
}

export async function listScreens(): Promise<ScreenList> {
  if (!inTauri) return { screens: [], current: null, audience: false }
  return call<ScreenList>('screens')
}

/** Match the native key so two monitors of the same model stay selectable. */
export const displayKey = (s: Screen) => `display:${s.x},${s.y}:${s.name}`

/** The selected audience and presenter screens, or null for this window only. */
export async function planScreens(preference: string): Promise<ScreenPlan | null> {
  if (!inTauri || preference === 'single') return null
  return call<ScreenPlan | null>('screens_plan', { preference: preference === 'auto' ? null : preference })
}

export function openAudience(screen: Screen): Promise<void> {
  if (!inTauri) return Promise.resolve()
  return serial(() => call('audience_open', { screen }))
}

export function closeAudience(): Promise<void> {
  if (!inTauri) return Promise.resolve()
  return serial(() => call('audience_close'))
}

/** Places the main window on `screen` for the presenter view. */
export function placePresenter(screen: Screen, fullscreen: boolean): Promise<void> {
  if (!inTauri) return Promise.resolve()
  return serial(() => call('presenter_place', { screen, fullscreen }))
}

/** Leaves the presenter's full screen and puts the main window back. */
export function restorePresenter(): Promise<void> {
  if (!inTauri) return Promise.resolve()
  return serial(() => call('presenter_restore'))
}

export async function powerHint(path: string): Promise<string | null> {
  return call<string | null>('power_hint', { path }).catch(() => null)
}

export async function lowPower(): Promise<boolean> {
  return inTauri && call<boolean>('low_power').catch(() => false)
}

/** Prevents display sleep while presenting. Resolves to whether the request is active. */
export async function keepAwake(on: boolean): Promise<boolean> {
  if (!inTauri) return false
  return call<boolean>('keep_awake', { on })
}

// ---------- Presenter ⇄ audience events ----------

/** Everything the audience window needs to show what the presenter shows. */
export interface AudienceState {
  /** Deck URL, or null for a black screen (nothing loaded yet). */
  src: string | null
  incoming?: { src: string; fixed: AudienceState['fixed'] }
  title: string
  /** A fixed canvas declared by the deck; null for a responsive deck. */
  fixed: { width: number; height: number } | null
  zoom: SlideZoom
  index: number
  replay: number
  smooth3D: boolean
  videoRetry: boolean
  videoRequest: number
  blank: 'none' | 'black' | 'white'
  /** Sound settings for the deck: this is the copy the audience hears. */
  audio: DeckAudio
  orbit?: SlideDrag
}

/** Readiness of the incoming deck, or sound information from the live deck. */
export interface AudienceReport {
  src?: string
  index?: number
  type: 'video' | 'prepared' | 'audio-route' | 'sound' | 'mic' | 'mic-request'
  status?: string
}

/** Input on the audience screen, forwarded to the presenter. */
export interface AudienceInput {
  key: string
  drag?: SlideDrag
}

const STATE = 'hppt-audience-state'
const READY = 'hppt-audience-ready'
const INPUT = 'hppt-audience-input'
const REPORT = 'hppt-audience-report'

function listenTo<T>(event: string, handler: (payload: T) => void): () => void {
  if (!inTauri) return () => {}
  let unlisten: (() => void) | undefined
  let disposed = false
  import('@tauri-apps/api/event').then(({ listen }) =>
    listen<T>(event, (e) => handler(e.payload)).then((fn) => (disposed ? fn() : (unlisten = fn))),
  )
  return () => {
    disposed = true
    unlisten?.()
  }
}

async function emit(event: string, payload?: unknown): Promise<void> {
  if (!inTauri) return
  const { emitTo } = await import('@tauri-apps/api/event')
  await emitTo(event === STATE ? AUDIENCE_LABEL : 'main', event, payload)
}

export const sendAudienceState = (state: AudienceState) => emit(STATE, state)
export const onAudienceState = (handler: (state: AudienceState) => void) => listenTo(STATE, handler)
// Actual CSS dimensions can change after the native window opens or moves to another display.
export const sendAudienceReady = () => emit(READY, { width: window.innerWidth, height: window.innerHeight })
export const onAudienceReady = (handler: (size: Viewport) => void) =>
  listenTo<Viewport>(READY, (size) => {
    if (size && Number.isInteger(size.width) && Number.isInteger(size.height) && size.width > 0 && size.height > 0) handler(size)
  })
export const sendAudienceInput = (input: AudienceInput) => emit(INPUT, input)
export const sendAudienceReport = (report: AudienceReport) => emit(REPORT, report)
export const onAudienceReport = (handler: (report: AudienceReport) => void) =>
  listenTo<AudienceReport>(REPORT, (p) => p && typeof p.type === 'string' && handler(p))
export const onAudienceInput = (handler: (input: AudienceInput) => void) =>
  listenTo<AudienceInput>(INPUT, (p) => p && typeof p.key === 'string' && handler(p))
