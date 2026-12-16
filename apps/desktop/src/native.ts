// Bridge to the Tauri backend. When the interface runs in a plain browser
// (design review, tests), the same functions fall back to browser APIs.
import { isTauri, invoke, convertFileSrc } from '@tauri-apps/api/core'
import type { Appearance } from '@hppt/ui/theme'

export type DeckKind = 'html' | 'hppt' | 'zip'

export interface DeckFile {
  path: string
  name: string
  kind: DeckKind
  bytes: number
  modified_ms: number | null
  /** A password-protected package. */
  locked: boolean
}

export const inTauri = isTauri()
export const website = { home: 'https://hppt.dev', templates: 'https://hppt.dev/template' } as const
export const openWebsite = (page: keyof typeof website) => invoke<void>('open_website', { page })
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

const KINDS: Record<string, DeckKind> = { html: 'html', htm: 'html', hppt: 'hppt', zip: 'zip' }

function kindOf(name: string): DeckKind | undefined {
  return KINDS[name.split('.').pop()?.toLowerCase() ?? '']
}

/** Validates candidate paths natively; returns accepted decks and the number skipped. */
export async function inspectPaths(paths: string[]): Promise<[DeckFile[], number]> {
  if (inTauri) return invoke<[DeckFile[], number]>('inspect_paths', { paths })
  const decks: DeckFile[] = []
  for (const path of paths) {
    const kind = kindOf(path)
    if (kind) decks.push({ path, name: path.replace(/\.[^.]+$/, ''), kind, bytes: 0, modified_ms: null, locked: false })
  }
  return [decks, paths.length - decks.length]
}

/** Shows the system open dialog. Returns chosen paths, or an empty list if cancelled. */
export async function chooseFiles(title: string): Promise<string[]> {
  if (!inTauri) return []
  const { open } = await import('@tauri-apps/plugin-dialog')
  const result = await open({
    title,
    multiple: true,
    filters: [{ name: 'Decks', extensions: ['hppt', 'html', 'htm', 'zip'] }],
  })
  if (!result) return []
  return Array.isArray(result) ? result : [result]
}

export type DropEvent = { type: 'enter' } | { type: 'leave' } | { type: 'drop'; paths: string[] }

/** Subscribes to file drag and drop on the window. Returns an unsubscribe function. */
export function onFileDrop(handler: (event: DropEvent) => void): () => void {
  if (inTauri) {
    let unlisten: (() => void) | undefined
    let disposed = false
    import('@tauri-apps/api/webview').then(({ getCurrentWebview }) =>
      getCurrentWebview()
        .onDragDropEvent((e) => {
          const p = e.payload
          if (p.type === 'enter' || p.type === 'over') handler({ type: 'enter' })
          else if (p.type === 'leave') handler({ type: 'leave' })
          else if (p.type === 'drop') handler({ type: 'drop', paths: p.paths })
        })
        .then((fn) => (disposed ? fn() : (unlisten = fn))),
    )
    return () => {
      disposed = true
      unlisten?.()
    }
  }
  // Browser fallback: file names only, enough for reviewing the interface.
  let depth = 0
  const enter = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    if (depth++ === 0) handler({ type: 'enter' })
  }
  const over = (e: DragEvent) => e.preventDefault()
  const leave = () => {
    if (--depth <= 0) {
      depth = 0
      handler({ type: 'leave' })
    }
  }
  const drop = (e: DragEvent) => {
    e.preventDefault()
    depth = 0
    handler({ type: 'drop', paths: Array.from(e.dataTransfer?.files ?? []).map((f) => f.name) })
  }
  window.addEventListener('dragenter', enter)
  window.addEventListener('dragover', over)
  window.addEventListener('dragleave', leave)
  window.addEventListener('drop', drop)
  return () => {
    window.removeEventListener('dragenter', enter)
    window.removeEventListener('dragover', over)
    window.removeEventListener('dragleave', leave)
    window.removeEventListener('drop', drop)
  }
}

/** Keeps the native title bar and window chrome in step with the chosen appearance. */
export async function setWindowTheme(appearance: Appearance): Promise<void> {
  if (!inTauri) return
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  await getCurrentWindow().setTheme(appearance === 'system' ? null : appearance)
}

/** Formats a shortcut for the current platform, e.g. "⌘O" or "Ctrl+O". */
export function shortcut(key: string, mod = true): string {
  if (!mod) return key
  return isMac ? `⌘${key}` : `Ctrl+${key}`
}

// ---------- Decks ----------

export interface DeckHandle {
  /** Native deck id, released with closeDeck. */
  id: string | null
  /** URL for the frame (Tauri), or a full document for srcdoc (browser preview). */
  src?: string
  srcdoc?: string
  kind: DeckKind
  manifest: Record<string, unknown> | null
  encrypted: boolean
  /** Files a ZIP folder deck refers to but does not contain. */
  missing: string[]
}

export class DeckOpenError extends Error {
  constructor(public code: string, public detail = '') {
    super(code)
  }
}

interface NativeDeckInfo {
  id: string
  kind: DeckKind
  manifest: Record<string, unknown> | null
  encrypted: boolean
  missing: string[]
}

async function nativeOpen(command: string, args: Record<string, unknown>): Promise<DeckHandle> {
  const { convertFileSrc } = await import('@tauri-apps/api/core')
  try {
    const info = await invoke<NativeDeckInfo>(command, args)
    return { id: info.id, src: convertFileSrc(info.id, 'hpptdeck') + '/index.html', kind: info.kind, manifest: info.manifest, encrypted: info.encrypted, missing: info.missing }
  } catch (e) {
    throw toDeckError(e)
  }
}

/** Browser preview only: emulates the native injection and policy with srcdoc. */
async function previewHandle(html: string): Promise<DeckHandle> {
  const bridge = (await import('../src-tauri/src/bridge.js?raw')).default
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; media-src data: blob:; font-src data: blob:">`
  const head = /<head(?:\s[^>]*)?>/i.exec(html) ?? /<html(?:\s[^>]*)?>/i.exec(html) ?? /<!doctype\s[^>]*>/i.exec(html)
  const at = head ? head.index + head[0].length : 0
  const srcdoc = html.slice(0, at) + csp + `<script>${bridge}</script>` + html.slice(at)
  return { id: null, srcdoc, kind: 'html', manifest: null, encrypted: false, missing: [] }
}

function toDeckError(e: unknown): DeckOpenError {
  const err = e as { code?: string; detail?: string }
  return new DeckOpenError(err?.code ?? 'unknown', err?.detail ?? String(e))
}

/** Opens a deck file from disk. Throws DeckOpenError with a stable code. */
export async function openDeck(path: string, password?: string): Promise<DeckHandle> {
  if (inTauri) return nativeOpen('open_deck', { path, password: password ?? null })
  const response = await fetch(path)
  if (!response.ok) throw new DeckOpenError('not_found', path)
  return previewHandle(await response.text())
}

/** Opens deck HTML that ships with the app, such as the sample deck. */
export async function openDeckSource(html: string, session?: MediaSession): Promise<DeckHandle> {
  if (inTauri) return nativeOpen('open_deck_source', { html, assetId: session?.id ?? null })
  if (session) for (const [name, uri] of session.files) html = html.replaceAll(name, uri)
  return previewHandle(html)
}

export type ExportFormat = 'hppt' | 'html'

export interface ExportRequest {
  path: string
  /** Password of an encrypted source deck. */
  sourcePassword?: string
  format: ExportFormat
  /** Encrypts the exported package when set. */
  password?: string
  /** File name suggested in the save dialog. */
  suggestedName: string
  dialogTitle: string
}

export const canExport = inTauri

/**
 * Asks where to save, then exports. Resolves to the saved file name, or null if the
 * user cancelled the save dialog. Throws DeckOpenError with a stable code.
 */
export async function exportDeck(request: ExportRequest): Promise<string | null> {
  if (!inTauri) throw new DeckOpenError('unknown', 'export needs the desktop app')
  const { save } = await import('@tauri-apps/plugin-dialog')
  const ext = request.format === 'hppt' ? 'hppt' : 'html'
  const dest = await save({
    title: request.dialogTitle,
    defaultPath: `${request.suggestedName}.${ext}`,
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  })
  if (!dest) return null
  try {
    await invoke('export_deck', {
      path: request.path,
      html: null,
      sourcePassword: request.sourcePassword ?? null,
      dest,
      format: request.format,
      password: request.password ?? null,
    })
  } catch (e) {
    throw toDeckError(e)
  }
  return dest.split(/[\\/]/).pop() ?? dest
}

export async function closeDeck(handle: DeckHandle): Promise<void> {
  if (inTauri && handle.id) await invoke('close_deck', { id: handle.id })
}

export async function setFullscreen(on: boolean): Promise<void> {
  if (!inTauri) return
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  await getCurrentWindow().setFullscreen(on)
}

// ---------- Files opened from outside (command line, Finder) ----------

/** Takes deck paths waiting to be opened. Each path is returned once. */
export async function takeLaunchPaths(): Promise<string[]> {
  if (!inTauri) return []
  return invoke<string[]>('take_launch_paths')
}

/** Calls `handler` whenever the system asks the app to open files while it runs. */
export function onOpenRequest(handler: () => void): () => void {
  if (!inTauri) return () => {}
  let unlisten: (() => void) | undefined
  let disposed = false
  import('@tauri-apps/api/event').then(({ listen }) =>
    listen('open-paths', () => handler()).then((fn) => (disposed ? fn() : (unlisten = fn))),
  )
  return () => {
    disposed = true
    unlisten?.()
  }
}

export type MediaSession = { id: string; files: Map<string, string> }
export async function editableSource(path: string): Promise<{ session: MediaSession; html: string }> {
  const files = new Map<string, string>()
  if (inTauri) {
    const [id, html] = await invoke<[string, string]>('begin_edit', { path })
    return { session: { id, files }, html }
  }
  const response = await fetch(path)
  if (!response.ok) throw new DeckOpenError('not_found')
  const raw = await response.text()
  const html = import.meta.env.DEV ? await (await import('./webMedia')).extract(files, raw) : raw
  return { session: { id: '', files }, html }
}
export function releaseEdit(session: MediaSession) {
  if (session.id) void invoke('close_deck', { id: session.id })
  session.files.clear()
}
export function mediaUrl(session: MediaSession | undefined, value: string) {
  if (value.startsWith('data:')) return value
  if (!session || !/^assets\/[0-9a-f]{64}\.[a-z0-9]+$/.test(value)) return undefined
  return inTauri ? convertFileSrc(session.id, 'hpptdeck') + '/' + value : session.files.get(value)
}
const extensions = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'],
  video: ['mp4', 'webm', 'm4v', 'mov'],
}
export async function addMedia(session: MediaSession, file: File | null, kind: keyof typeof extensions) {
  if (inTauri) {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const path = await open({ multiple: false, filters: [{ name: kind.toUpperCase(), extensions: extensions[kind] }] })
    if (!path) return null
    const value = await invoke<string>('add_media', { id: session.id, path, kind })
    return { value, filename: path.split(/[\\/]/).pop() }
  }
  if (!file || !import.meta.env.DEV) return null
  return { value: await (await import('./webMedia')).add(session.files, file), filename: file.name }
}

export async function saveEdit(
  path: string,
  original: string,
  html: string,
  saveAs: boolean,
  importing: boolean,
  session: MediaSession,
) {
  if (!inTauri) {
    if (!import.meta.env.DEV) throw new DeckOpenError('write_failed')
    const name = path.split(/[\\/]/).pop() || 'HPPT.html'
    return (await import('./webMedia')).download(session.files, name.replace(/\.[^.]+$/, ''), html)
  }
  let dest: string | null = null
  if (saveAs || importing) {
    const { save } = await import('@tauri-apps/plugin-dialog')
    const filters = [{ name: 'HPPT', extensions: ['hppt'] }]
    if (saveAs) filters.push({ name: 'HTML', extensions: ['html', 'htm'] })
    dest = await save({ defaultPath: path.replace(/\.[^./\\]+$/, '.hppt'), filters })
    if (dest && !saveAs && kindOf(dest) !== 'hppt') throw new DeckOpenError('unsupported_kind')
    if (!dest) return null
  }
  await invoke('save_edit', { path, original, html, dest, id: session.id })
  return dest ?? path
}

// Keyboard accelerators must work even when focus is inside an untrusted deck.
// Only the native menu and the host can save. Frame messages never authorize writes.
export async function editMenu(text: string, items: { text: string; accelerator: string; action: () => void }[]) {
  const { Menu } = await import('@tauri-apps/api/menu')
  const menu = isMac ? await Menu.default() : await Menu.new()
  await menu.insert({ text, items }, isMac ? 1 : 0)
  const previous = isMac ? await menu.setAsAppMenu() : await menu.setAsWindowMenu()
  return async () => {
    if (isMac) await previous?.setAsAppMenu()
    else await (previous ?? (await Menu.new())).setAsWindowMenu()
    await menu.close()
  }
}
