// What the player knows about a running deck, read from the HPPT bridge, and small helpers
// shared by the single-screen show, the presenter view and the audience window.

export const MAX_STEPS = 2000

export interface ShowStep {
  title?: string
  note?: string
  page?: number
}

export interface DeckMeta {
  protocol: 'hppt' | 'huique' | 'auto' | 'single'
  title: string
  steps: ShowStep[]
  /** Capabilities declared in window.hppt.permissions, such as "microphone". */
  permissions: string[]
}

export type Blank = 'none' | 'black' | 'white'

export interface Viewport {
  width: number
  height: number
}

/** A fixed canvas declared by the deck; null means the deck adapts to the screen. */
export function readViewport(value: unknown): Viewport | null {
  const v = (value ?? {}) as Record<string, unknown>
  const width = Number(v.width)
  const height = Number(v.height)
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null
  if (width < 320 || height < 240 || width > 7680 || height > 4320) return null
  return { width, height }
}

/** Validates what the bridge reported. The deck is untrusted, so nothing is taken as-is. */
export function readDeck(data: unknown): DeckMeta {
  const d = (data ?? {}) as Record<string, unknown>
  const raw = (d.deck ?? {}) as Record<string, unknown>
  const protocol = d.protocol === 'hppt' || d.protocol === 'huique' || d.protocol === 'auto' ? d.protocol : 'single'
  const list = Array.isArray(raw.steps) ? raw.steps.slice(0, MAX_STEPS) : []
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined)
  const steps: ShowStep[] = list.map((s) => {
    const o = (s ?? {}) as Record<string, unknown>
    const page = typeof o.page === 'number' && Number.isFinite(o.page) && o.page >= 1 ? Math.floor(o.page) : undefined
    return { title: str(o.title, 80), note: str(o.note, 4000), page }
  })
  const permissions = (protocol === 'hppt' || protocol === 'huique') && Array.isArray(raw.permissions)
    ? raw.permissions.filter((p): p is string => typeof p === 'string').slice(0, 8).map((p) => p.slice(0, 40))
    : []
  return { protocol, title: str(raw.title, 120) ?? '', steps: steps.length ? steps : [{}], permissions }
}

/** Elapsed time as m:ss or h:mm:ss. */
export function clock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000)
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** A stopwatch that can be paused and reset. */
export interface Timer {
  /** Time banked before the current run. */
  banked: number
  /** When the current run started; null while paused or before the deck is ready. */
  since: number | null
}

export const elapsed = (timer: Timer, now: number) => timer.banked + (timer.since === null ? 0 : now - timer.since)
