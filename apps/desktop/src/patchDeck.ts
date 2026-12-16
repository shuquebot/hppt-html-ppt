// Parse without executing HTML or fetching resources. Offsets always refer to the original input.
import type { Background } from './backgrounds'
import { parse, type DefaultTreeAdapterMap } from 'parse5'

export type FieldKind = 'text' | 'image' | 'video' | 'audio'
type Range = { startOffset: number; endOffset: number }
type MediaAttrs = { insert: number; style?: Range; css: string; hasWidth: boolean; mime?: Range }
export type MediaBox = { width: number; height: number; fit: string; intrinsic: number }
export type Field = {
  media?: MediaAttrs
  kind: FieldKind
  start: number
  end: number
  value: string
  label: string
  page: number
}
export const MAX_HTML = 16 * 1024 * 1024

export function fieldsOf(html: string) {
  const root = parse(html, { sourceCodeLocationInfo: true })
  const fields: Field[] = []
  let count = 0
  const queue: { node: DefaultTreeAdapterMap['node']; page: number }[] = [{ node: root, page: 0 }]
  while (queue.length) {
    const { node, page: parentPage } = queue.pop()!
    let page = parentPage
    if ('tagName' in node) {
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? ''
      if (
        /^(head|style|script|noscript|template|iframe|object|canvas|svg|math|textarea|select|xmp|plaintext)$/.test(
          node.tagName,
        )
      )
        continue
      if (
        attr('class')
          .split(/\s+/)
          .some((c) => ['hppt-slide', 'slide', 'page'].includes(c)) ||
        node.attrs.some((a) => a.name === 'data-slide' || (node.tagName === 'section' && a.name === 'data-page')) ||
        (node.tagName === 'section' &&
          node.parentNode &&
          'attrs' in node.parentNode &&
          node.parentNode.attrs.some((a) => a.name === 'class' && a.value.split(/\s+/).includes('slides')))
      )
        page = ++count
      const parent = node.parentNode
      const source =
        node.tagName === 'source' &&
        parent &&
        'tagName' in parent &&
        (parent.tagName === 'video' || parent.tagName === 'audio')
      if (node.tagName === 'img' || node.tagName === 'video' || node.tagName === 'audio' || source) {
        const range = node.sourceCodeLocation?.attrs?.src
        if (range && !attr('srcset')) {
          const value = attr('src')
          const kind =
            node.tagName === 'img'
              ? 'image'
              : node.tagName === 'audio' || (source && parent.tagName === 'audio')
                ? 'audio'
                : 'video'
          const media = source ? parent : node
          const loc = media.sourceCodeLocation
          fields.push({
            media: loc?.startTag
              ? {
                  insert: loc.startTag.startOffset + media.tagName.length + 1,
                  style: loc.attrs?.style,
                  css: media.attrs.find((a) => a.name === 'style')?.value ?? '',
                  hasWidth: !!loc.attrs?.width,
                  mime: source ? node.sourceCodeLocation?.attrs?.type : undefined,
                }
              : undefined,
            kind,
            start: range.startOffset,
            end: range.endOffset,
            value,
            page,
            label: attr('alt') || attr('title') || (value.startsWith('data:') ? '' : (value.split('/').pop() ?? '')),
          })
        }
        if (!source && (node.tagName === 'video' || node.tagName === 'audio') && !range) {
          for (const child of [...node.childNodes].reverse()) {
            if ('tagName' in child && child.tagName === 'source') queue.push({ node: child, page })
          }
        }
        continue
      }
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) queue.push({ node: node.childNodes[i], page })
    } else if ('value' in node && node.value.trim() && node.sourceCodeLocation) {
      const { startOffset, endOffset } = node.sourceCodeLocation
      const raw = html.slice(startOffset, endOffset)
      const start = startOffset + raw.length - raw.trimStart().length
      const end = startOffset + raw.trimEnd().length
      if (end > start && !raw.includes('<'))
        fields.push({ kind: 'text', start, end, label: '', value: node.value.trim(), page })
    }
  }
  return fields.sort((a, b) => a.start - b.start)
}

export type Style = { bold?: boolean; italic?: boolean; underline?: boolean; color?: string }
export type Mark = { from: number; to: number; style: Style }
export type Change = { box?: MediaBox; background?: Background; value: string; marks?: Mark[]; filename?: string }
export type Edits = Map<number, Change>

// Use UTF-16 offsets just like textarea.selectionStart. Empty selection styles the whole fragment.
export function paint(change: Change, start: number, end: number, key: keyof Style, color?: string): Change {
  const { value, marks = [] } = change
  const [a, b] = start === end ? [0, value.length] : [start, end]
  const borders = [...new Set([0, a, b, value.length, ...marks.flatMap((m) => [m.from, m.to])])].sort((x, y) => x - y)
  const at = (i: number) => marks.find((m) => m.from <= i && i < m.to)?.style ?? {}
  const enabled = !at(a)[key]
  const next: Mark[] = []
  for (let i = 1; i < borders.length; i++) {
    const from = borders[i - 1],
      to = borders[i]
    const style = { ...at(from) }
    if (from >= a && to <= b) {
      if (key === 'color') style.color = color
      else style[key] = enabled
    }
    if (Object.values(style).some(Boolean)) next.push({ from, to, style })
  }
  return { value, marks: next }
}

// Keep runs on either side of the typing cursor, expanding styles within a run.
export function retype(change: Change, value: string): Change {
  const old = change.value
  let a = 0,
    b = 0
  while (a < Math.min(old.length, value.length) && old[a] === value[a]) a++
  while (b < Math.min(old.length, value.length) - a && old[old.length - 1 - b] === value[value.length - 1 - b]) b++
  const move = (x: number, end: boolean) =>
    x <= a ? x : x >= old.length - b ? x + value.length - old.length : end ? a : value.length - b
  const marks = change.marks
    ?.map((m) => ({ from: move(m.from, false), to: move(m.to, true), style: m.style }))
    .filter((m) => m.to > m.from)
  return { value, marks }
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function richText({ value, marks }: Change) {
  const chunk = (s: string) => escape(s).replaceAll('\n', '<br>')
  let text = '',
    cursor = 0
  for (const { from, to, style } of marks ?? []) {
    const css = [
      style.bold && 'font-weight:700',
      style.italic && 'font-style:italic',
      style.underline && 'text-decoration:underline',
      style.color && /^#[0-9a-f]{6}$/i.test(style.color) && 'color:' + style.color,
    ]
      .filter(Boolean)
      .join(';')
    text += chunk(value.slice(cursor, from)) + '<span style="' + css + '">' + chunk(value.slice(from, to)) + '</span>'
    cursor = to
  }
  return text + chunk(value.slice(cursor))
}

function quoted(value: string) {
  return escape(value).replaceAll('"', '&quot;')
}

// Leave sizing rules in the original CSS. Supply an aspect ratio for media
// whose automatic height otherwise changes when the new file has a different shape.
export function applyChanges(html: string, fields: Field[], changes: Edits, mark = false) {
  const patches: { start: number; end: number; text: string }[] = []
  const sized = new Set<number>()
  for (const field of fields) {
    const change = changes.get(field.start)
    if (!change && !mark) continue
    const { start, end, media } = field
    const segment = !change
      ? html.slice(start, end)
      : field.kind === 'text'
        ? richText(change)
        : 'src="' + quoted(change.value) + '"'
    const id = 'data-hppt-field="' + start + '"'
    const text = !mark
      ? segment
      : field.kind === 'text'
        ? '<hppt-field contenteditable="plaintext-only" spellcheck="false" ' + id + '>' + segment + '</hppt-field>'
        : id + ' ' + segment
    patches.push({ start, end, text })
    const type = change?.value.match(/^data:((?:audio|video)\/[a-z0-9.+-]+);/i)?.[1]
    if (media?.mime && change?.value.startsWith('assets/'))
      patches.push({ start: media.mime.startOffset, end: media.mime.endOffset, text: '' })
    if (type && media?.mime)
      patches.push({ start: media.mime.startOffset, end: media.mime.endOffset, text: 'type="' + type + '"' })
    if (!media || !change?.box || sized.has(media.insert)) continue
    sized.add(media.insert)
    const { width, height, fit, intrinsic } = change.box
    let attrs = !media.hasWidth && width === intrinsic ? ' width="' + width + '"' : ''
    if (!/(?:^|;)\s*aspect-ratio\s*:/i.test(media.css)) {
      let css = media.css.trim()
      if (css && !css.endsWith(';')) css += ';'
      css += 'aspect-ratio:' + width + '/' + height
      if (fit === 'fill' && !/object-fit\s*:/i.test(css)) css += ';object-fit:cover'
      const style = 'style="' + quoted(css) + '"'
      if (media.style) patches.push({ start: media.style.startOffset, end: media.style.endOffset, text: style })
      else attrs += ' ' + style
    }
    if (attrs) patches.push({ start: media.insert, end: media.insert, text: attrs })
  }
  let result = '',
    cursor = 0
  for (const p of patches.sort((a, b) => a.start - b.start)) {
    if (p.start < cursor) throw Error('Overlapping source ranges')
    result += html.slice(cursor, p.start) + p.text
    cursor = p.end
  }
  return result + html.slice(cursor)
}
