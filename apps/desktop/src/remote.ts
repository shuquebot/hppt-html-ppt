// Phone remote over the local network (see src-tauri/src/remote.rs).
// Every function is a no-op outside Tauri, so the interface still runs in a plain browser.
import { useCallback, useEffect, useState } from 'react'
import { inTauri } from './native'

/** Returned when the remote starts: the address in the QR code and the 4-digit pairing code. */
export interface RemoteInfo {
  url: string
  code: string
  /** SVG markup of the QR code for `url`, generated natively. */
  qr_svg: string
}

export interface RemoteStatus {
  running: boolean
  url: string | null
  code: string | null
  qr_svg: string | null
  /** Paired phones that are connected right now. */
  phones: number
  /** Other addresses of this computer, for networks where the first one does not work. */
  alternatives: string[]
  alternative_qrs: Record<string, string>
}

export type RemoteBlank = 'none' | 'black' | 'white'

/** What the phone shows. `step` is the zero-based step index. */
export interface RemoteState {
  title: string
  step: number
  total: number
  page: number
  pages: number
  note: string
  nextTitle: string
  elapsedMs: number
  paused: boolean
  video: number
  blank: RemoteBlank
}

/**
 * A command from a phone. `from` is the step the phone saw; next/prev that no longer match
 * the current step have already been dropped natively, so commands can be applied as they come.
 * `black` and `white` toggle that blank screen.
 */
export type RemoteCommand =
  | { op: 'next' | 'prev'; from: number }
  | { op: 'play'; from: number; video: number }
  | { op: 'goto'; from: number | null; index: number }
  | { op: 'black' | 'white'; from: number | null }

export class RemoteError extends Error {
  constructor(public code: string, public detail = '') {
    super(code)
  }
}

export const STOPPED: RemoteStatus = { running: false, url: null, code: null, qr_svg: null, phones: 0, alternatives: [], alternative_qrs: {} }

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  try {
    return await invoke<T>(command, args)
  } catch (e) {
    const err = e as { code?: string; detail?: string }
    throw new RemoteError(err?.code ?? 'unknown', err?.detail ?? String(e))
  }
}

/** Starts the remote server, or returns the running one. Null outside Tauri. Throws RemoteError. */
export async function startRemote(): Promise<RemoteInfo | null> {
  if (!inTauri) return null
  return call<RemoteInfo>('remote_start')
}

/** Stops the server and disconnects every phone. */
export async function stopRemote(): Promise<void> {
  if (!inTauri) return
  await call('remote_stop')
}

export async function remoteStatus(): Promise<RemoteStatus> {
  if (!inTauri) return STOPPED
  return call<RemoteStatus>('remote_status')
}

/** Sends the current presentation state to paired phones. Call on every change of step, blank or notes. */
export async function publishRemote(state: RemoteState): Promise<void> {
  if (!inTauri) return
  await call('remote_publish', { state })
}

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

const OPS = new Set(['next', 'prev', 'goto', 'play', 'black', 'white'])

/** Calls `handler` for each command from a phone. Returns an unsubscribe function. */
export function onRemoteCommand(handler: (command: RemoteCommand) => void): () => void {
  return listenTo<RemoteCommand>('remote-command', (payload) => {
    if (payload && OPS.has(payload.op)) handler(payload)
  })
}

/** Calls `handler` when phones connect or leave, or when the link and code are replaced. */
export function onRemoteStatus(handler: (status: RemoteStatus) => void): () => void {
  return listenTo<RemoteStatus>('remote-status', handler)
}

/** Current remote status, kept up to date by native events. `refresh` re-reads it on demand. */
export function useRemoteStatus(): { status: RemoteStatus; refresh: () => void } {
  const [status, setStatus] = useState<RemoteStatus>(STOPPED)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    void remoteStatus().then((s) => alive && setStatus(s), () => {})
    const off = onRemoteStatus((s) => alive && setStatus(s))
    return () => {
      alive = false
      off()
    }
  }, [tick])
  return { status, refresh: useCallback(() => setTick((n) => n + 1), []) }
}
