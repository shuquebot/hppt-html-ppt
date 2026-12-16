// Sound output and microphone: listing devices, remembering the presenter's choice, and the
// settings each running copy of a deck receives through the bridge (spec §7).
//
// Tier 1 routing happens inside the deck: the bridge calls setSinkId on its media elements
// and audio contexts. Engines without setSinkId, or frames that cannot see device names,
// play on the system default output; the interface says so instead of pretending.
import { useCallback, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { inTauri, isMac } from './native'

/** A device the presenter chose. The id can change between sessions; the label is the fallback. */
export interface SavedDevice {
  id: string
  label: string
}

/** null = follow the system default output. */
export type OutputChoice = SavedDevice | null
export type MicChoice = SavedDevice | 'default' | 'off'

export interface AudioDevice {
  id: string
  label: string
}

export interface DeviceList {
  /** This window can list devices at all. */
  available: boolean
  /** Device names are visible (only after microphone access was granted in this window). */
  labelled: boolean
  outputs: AudioDevice[]
  inputs: AudioDevice[]
  /** Names of the system defaults, where the engine reports them (Chromium does). */
  defaultOutput: string
  defaultInput: string
}

const EMPTY: DeviceList = { available: false, labelled: false, outputs: [], inputs: [], defaultOutput: '', defaultInput: '' }

/** What one running copy of a deck is told about sound. Mirrors the bridge's `audio` message. */
export interface DeckAudio {
  muted: boolean
  /** 0–1, applied on top of the deck's own media volume. */
  volume: number
  sinkId: string
  sinkLabel: string
  /** allow: the chosen microphone; silent: a silent track (previews); deny: NotAllowedError. */
  mic: 'allow' | 'silent' | 'deny'
  micId: string
  micLabel: string
}

/** Previews and other copies that must never be heard. */
export const SILENT_COPY: DeckAudio = { muted: true, volume: 1, sinkId: '', sinkLabel: '', mic: 'silent', micId: '', micLabel: '' }

/** How the bridge placed the deck's sound, as reported in `audio-route`. */
export type RouteStatus = 'default' | 'ok' | 'unsupported' | 'hidden' | 'missing' | 'failed'

export function readRoute(data: Record<string, unknown>): RouteStatus | null {
  const s = data.status
  return s === 'default' || s === 'ok' || s === 'unsupported' || s === 'hidden' || s === 'missing' || s === 'failed' ? s : null
}

/** Whether sound really goes to the chosen device (or the default was chosen anyway). */
export const routed = (status: RouteStatus | null) => status === 'ok' || status === 'default'

const media = () => (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined)

/** Chromium lists the system default and the Windows communications device as aliases. */
const isAlias = (id: string) => id === 'default' || id === 'communications'
const stripDefault = (label: string) => label.replace(/^(Default|Communications) - /, '')

export async function listDevices(): Promise<DeviceList> {
  const md = media()
  const [output, input] = inTauri && isMac
    ? await invoke<[string | null, string | null]>('audio_defaults').catch(() => [])
    : []
  const defaults = { defaultOutput: output ?? '', defaultInput: input ?? '' }
  if (!md?.enumerateDevices) return { ...EMPTY, ...defaults }
  let all: MediaDeviceInfo[]
  try {
    all = await md.enumerateDevices()
  } catch {
    return { ...EMPTY, ...defaults }
  }
  const pick = (kind: MediaDeviceKind) =>
    all.filter((d) => d.kind === kind && d.deviceId && !isAlias(d.deviceId)).map((d) => ({ id: d.deviceId, label: d.label }))
  const alias = (kind: MediaDeviceKind) => stripDefault(all.find((d) => d.kind === kind && d.deviceId === 'default')?.label ?? '')
  return {
    available: true,
    labelled: all.some((d) => d.kind === 'audioinput' && d.label),
    outputs: pick('audiooutput'),
    inputs: pick('audioinput'),
    defaultOutput: alias('audiooutput') || defaults.defaultOutput,
    defaultInput: alias('audioinput') || defaults.defaultInput,
  }
}

/**
 * Asks for microphone access once so device names become visible. On macOS this is when the
 * system asks the user, which must happen here or before a show, never in the middle of one.
 */
export async function unlockDeviceNames(choice: MicChoice = 'default'): Promise<'granted' | 'denied' | 'unavailable'> {
  const md = media()
  if (choice === 'off' || !md?.getUserMedia) return 'unavailable'
  try {
    const stream = await md.getUserMedia({ audio: typeof choice === 'object' ? { deviceId: { exact: choice.id } } : true })
    stream.getTracks().forEach((t) => t.stop())
    return 'granted'
  } catch (e) {
    return (e as DOMException)?.name === 'NotFoundError' ? 'unavailable' : 'denied'
  }
}

export type Presence = 'default' | 'present' | 'missing' | 'unknown'

/**
 * Finds a saved device in the current list, by id first and then by name.
 * 'unknown' means the list cannot say (names hidden and the id not found): callers must not
 * treat that as a disconnection.
 */
export function findSaved(saved: SavedDevice | null, list: AudioDevice[], labelled: boolean): { presence: Presence; device?: AudioDevice } {
  if (!saved) return { presence: 'default' }
  const byId = list.find((d) => d.id === saved.id)
  if (byId && (!labelled || !saved.label || byId.label === saved.label)) return { presence: 'present', device: byId }
  const byLabel = saved.label ? list.find((d) => d.label === saved.label) : undefined
  if (byLabel) return { presence: 'present', device: byLabel }
  return { presence: labelled ? 'missing' : 'unknown' }
}

/** The device list, refreshed whenever devices are plugged in or out. */
export function useAudioDevices(): { list: DeviceList; loaded: boolean; refresh: () => Promise<void> } {
  const [list, setList] = useState<DeviceList | null>(null)
  const refresh = useCallback(() => listDevices().then(setList), [])
  useEffect(() => {
    let alive = true
    const load = () => void listDevices().then((l) => alive && setList(l))
    load()
    const md = media()
    md?.addEventListener?.('devicechange', load)
    window.addEventListener('focus', load)
    // Some engines miss devicechange for Bluetooth and HDMI audio; poll as a backstop.
    const timer = setInterval(load, 3000)
    return () => {
      alive = false
      md?.removeEventListener?.('devicechange', load)
      window.removeEventListener('focus', load)
      clearInterval(timer)
    }
  }, [])
  return { list: list ?? EMPTY, loaded: list !== null, refresh }
}

/** The bridge settings for the copy of the deck that is heard. */
export function soundCopy(
  output: OutputChoice,
  mic: MicChoice,
  opts: { muted: boolean; micDeclared: boolean },
): DeckAudio {
  const device = typeof mic === 'object' ? mic : null
  return {
    muted: opts.muted,
    volume: 1,
    sinkId: output?.id ?? '',
    sinkLabel: output?.label ?? '',
    mic: mic !== 'off' && opts.micDeclared ? 'allow' : 'deny',
    micId: device?.id ?? '',
    micLabel: device?.label ?? '',
  }
}

/** Whether the deck asks for the microphone, from its manifest or its window.hppt object. */
export function declaresMicrophone(...lists: unknown[]): boolean {
  return lists.some((l) => Array.isArray(l) && l.includes('microphone'))
}

/** Whether the manifest says the deck has sound or video (spec manifest `media`). */
export function manifestHasMedia(manifest: Record<string, unknown> | null): boolean {
  const m = (manifest?.media ?? null) as Record<string, unknown> | null
  return !!m && (m.audio === true || m.video === true)
}

/** The system settings page for sound output, or microphone privacy. */
export async function openSoundSettings(pane: 'sound' | 'microphone' = 'sound'): Promise<void> {
  if (!inTauri) return
  await invoke('open_sound_settings', { pane })
}

/** A live input level (0–1) for the chosen microphone, for the settings meter. */
export function useMicLevel(choice: MicChoice, enabled: boolean): { level: number; error: string | null } {
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const key = choice === 'off' ? 'off' : choice === 'default' ? 'default' : `${choice.id}|${choice.label}`
  useEffect(() => {
    setLevel(0)
    setError(null)
    const md = media()
    if (!enabled || choice === 'off') return
    if (!md?.getUserMedia) {
      setError('NotSupportedError')
      return
    }
    let stopped = false
    let stream: MediaStream | null = null
    let ctx: AudioContext | null = null
    let raf = 0
    const constraints: MediaStreamConstraints = {
      audio: typeof choice === 'object' ? { deviceId: { exact: choice.id } } : true,
    }
    const stop = () => {
      if (stopped) return
      stopped = true
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
      void ctx?.close().catch(() => {})
    }
    const fail = (e: DOMException) => {
      if (stopped) return
      stop()
      setError(e?.name ?? 'Error')
    }
    md.getUserMedia(constraints).then(
      async (s) => {
        if (stopped) return s.getTracks().forEach((t) => t.stop())
        stream = s
        s.getAudioTracks()[0]?.addEventListener('ended', () => fail(new DOMException('Disconnected', 'NotFoundError')))
        ctx = new AudioContext()
        if (ctx.state === 'suspended') await ctx.resume()
        if (stopped) return
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 1024
        ctx.createMediaStreamSource(s).connect(analyser)
        const data = new Uint8Array(analyser.fftSize)
        const tick = () => {
          analyser.getByteTimeDomainData(data)
          let peak = 0
          for (const v of data) peak = Math.max(peak, Math.abs(v - 128))
          setLevel(Math.min(1, peak / 100))
          raf = requestAnimationFrame(tick)
        }
        tick()
      },
    ).catch(fail)
    return stop
    // `key` identifies the choice; the object itself changes identity on every render.
  }, [key, enabled])
  return { level, error }
}

/** A one-second tone deck. The settings play it through the same bridge path as a real deck. */
export const PROBE_DECK = `<!doctype html><html><head><meta charset="utf-8"><title>Sound test</title></head><body>
<audio id="a"></audio>
<script>
function tone() {
  var rate = 22050, n = rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf)
  function s(o, t) { for (var k = 0; k < t.length; k++) v.setUint8(o + k, t.charCodeAt(k)) }
  s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true)
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true)
  for (var k = 0; k < n; k++) {
    var env = Math.min(1, k / 600, (n - k) / 600)
    var f = k < n / 2 ? 660 : 880
    v.setInt16(44 + k * 2, Math.sin(2 * Math.PI * f * k / rate) * 9000 * env, true)
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
}
var a = document.getElementById('a')
a.src = tone()
window.hppt = { version: 1, steps: 3, goto: function (i) {
  a.pause(); a.currentTime = 0
  if (i > 0) a.play().then(function () { parent.postMessage({ hppt: 1, type: 'probe-playing' }, '*') })
    .catch(function (e) { parent.postMessage({ hppt: 1, type: 'error', message: 'probe: ' + e.name }, '*') })
} }
</script></body></html>`
