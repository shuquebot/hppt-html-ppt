import player from './backgroundPlayer.js?raw'
import type { Edits } from './patchDeck'

export type Fill =
  | { kind: 'solid'; from: string }
  | { kind: 'gradient'; from: string; to: string; angle: number }
  | { kind: 'image' | 'video'; src: string }
export type Background = { fill?: Fill; music?: { src: string; volume: number } }
export type Settings = Record<number, Background>
const start = '<script type="application/json" data-hppt-background="1">'
const middle = '</script><script data-hppt-background-player="1">'
const end = '</script>'
const color = (s: unknown) => typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s)
const media = (s: unknown, k: string) =>
  (typeof s === 'string' && /^assets\/[0-9a-f]{64}\.[a-z0-9]+$/.test(s)) ||
  (typeof s === 'string' &&
    s.startsWith('data:' + k + '/') &&
    /^data:[a-z]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(s))
function valid(bg: Background) {
  const { fill, music } = bg
  if (
    music &&
    (!Number.isFinite(music.volume) ||
      music.volume < 0 ||
      music.volume > 100 ||
      (music.src !== '' && !media(music.src, 'audio')))
  )
    return false
  if (!fill) return true
  switch (fill.kind) {
    case 'solid':
      return color(fill.from)
    case 'gradient':
      return color(fill.from) && color(fill.to) && Number.isFinite(fill.angle)
    case 'image':
    case 'video':
      return media(fill.src, fill.kind)
    default:
      return false
  }
}

// Reopen the editable layer without evaluating the supplied document.
export function backgroundSource(html: string): { base: string; settings: Settings } {
  const empty = { base: html, settings: {} }
  const at = html.lastIndexOf(start)
  if (at < 0) return empty
  const split = html.indexOf(middle, at + start.length)
  const stop = html.indexOf(end, split + middle.length)
  if (split < 0 || stop < 0) return empty
  try {
    const settings = JSON.parse(html.slice(at + start.length, split)) as Settings
    if (Object.entries(settings).some(([key, value]) => !/^\d{1,4}$/.test(key) || !valid(value))) return empty
    return { base: html.slice(0, at) + html.slice(stop + end.length), settings }
  } catch {
    return empty
  }
}

// Negative keys share the content undo stack without colliding with source offsets.
export const backgroundKey = (page: number) => -1 - page
export function collect(settings: Settings, edits: Edits) {
  const result = { ...settings }
  for (const [key, change] of edits)
    if (key < 0) {
      const page = -key - 1
      if (change.background?.music || change.background?.fill) result[page] = change.background
      else delete result[page]
    }
  return result
}
export function withBackground(html: string, settings: Settings) {
  if (!Object.keys(settings).length) return html
  const json = JSON.stringify(settings).replaceAll('<', '\\u003c')
  const tag = start + json + middle + player + end
  const at = html.toLowerCase().lastIndexOf('</body>')
  return at < 0 ? html + tag : html.slice(0, at) + tag + html.slice(at)
}
