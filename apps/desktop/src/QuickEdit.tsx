import { useEffect, useMemo, useRef, useState } from 'react'
import { usePrefs } from './prefs'
import { begin, record, travel } from './editHistory'
import {
  editMenu,
  isMac,
  closeDeck,
  editableSource,
  addMedia,
  releaseEdit,
  mediaUrl,
  type MediaSession,
  inTauri,
  openDeckSource,
  saveEdit,
  type DeckHandle,
} from './native'
import { DeckFrame } from './DeckFrame'
import { readDeck, readViewport, type DeckMeta, type Viewport } from './presentation'
import {
  applyChanges,
  fieldsOf,
  MAX_HTML,
  paint,
  retype,
  type FieldKind,
  type Change,
  type Style,
  type MediaBox,
} from './patchDeck'
import { Segmented } from './Settings'
import type { ShelfItem } from './shelf'
import type { MessageKey } from '@hppt/ui/i18n'
import agent from './editAgent.js?raw'
import './quick-edit.css'

const controls = ['bold', 'italic', 'underline'] as const
const swatches = ['#ffb642', '#f36d72', '#59cbb4', '#478aff', '#ffffff', '#111827']
const tools = `<style>
hppt-field[data-hppt-field]{cursor:text!important;user-select:text!important;-webkit-user-select:text!important;pointer-events:auto!important;caret-color:currentColor}
hppt-field:empty{display:inline-block;min-width:1ch;min-height:1em}
audio[data-hppt-field],img[data-hppt-field],video[data-hppt-field],video:has(source[data-hppt-field]){cursor:pointer!important;pointer-events:auto!important}
[data-hppt-field]:hover,[data-hppt-active],hppt-field:focus,video:has(source[data-hppt-field]):hover{outline:2px solid #438dff!important;outline-offset:3px;border-radius:3px}
</style><script>${agent}</script>`

const types = ['text', 'image', 'video', 'audio'] as const
import { BackgroundPanel, accept, type Pick } from './BackgroundPanel'
import { backgroundSource, backgroundKey, collect, withBackground } from './backgrounds'

export default function QuickEdit({
  item,
  close,
  done,
}: {
  item: ShelfItem
  close: () => void
  done: (dest: string) => void
}) {
  const { t } = usePrefs()
  const session = useRef<MediaSession | undefined>(undefined)
  const resolveMedia = (url: string) => mediaUrl(session.current, url)
  const dialog = useRef<HTMLDialogElement>(null)
  const [original, setOriginal] = useState('')
  const [list, showList] = useState(false)
  const [background, showBackground] = useState(false)
  const [allPages, setAllPages] = useState(false)
  const [focus, setFocus] = useState<{ id: number; start: number; end: number }>()
  const skipReload = useRef(false)
  const mediaBoxes = useRef(new Map<number, MediaBox>())
  const [kind, setKind] = useState<FieldKind>('text')
  const [history, setHistory] = useState(begin)
  const { edits, past, future } = history
  const [saved, setSaved] = useState<{ path: string; html: string }>()
  const path = saved?.path ?? item.path
  const importing = !saved && item.kind !== 'hppt'
  const saveButton = useRef<HTMLButtonElement>(null)
  const saveAsButton = useRef<HTMLButtonElement>(null)
  const fileName = saved ? path.split(/[\\/]/).pop() : item.name
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [discard, setDiscard] = useState(false)
  const [step, setStep] = useState(0)
  const [meta, setMeta] = useState<DeckMeta>()
  const [fixed, setFixed] = useState<Viewport | null>(null)
  const [handle, setHandle] = useState<DeckHandle>()
  const source = useMemo(() => backgroundSource(original), [original])
  const fields = useMemo(() => fieldsOf(source.base), [source])
  const settings = useMemo(() => collect(source.settings, edits), [source, edits])
  const html = useMemo(
    () => (!edits.size ? original : withBackground(applyChanges(source.base, fields, edits), settings)),
    [source, fields, edits, settings, original],
  )
  const page = meta?.steps[step]?.page ?? step + 1
  const editablePage = fields.some((f) => f.page === page) ? page : 0
  const scope = allPages ? 0 : editablePage
  const active = fields.find((f) => f.start === focus?.id)
  function format(key: keyof Style, color?: string) {
    if (!focus || active?.kind !== 'text') return
    const value = edits.get(active.start) ?? { value: active.value }
    const bound = (x: number) => Math.max(0, Math.min(value.value.length, x))
    change(active.start, paint(value, bound(focus.start), bound(focus.end), key, color))
  }
  function message(d: Record<string, unknown>) {
    if (d.type === 'ready') setMeta(readDeck(d))
    if (d.type === 'viewport') setFixed(readViewport(d))
    // The frame can only move focus. A real key release in the host is
    // required before writing a file when a WebView consumes the accelerator.
    if (d.type === 'edit-focus-save' && document.activeElement instanceof HTMLIFrameElement) {
      const button = d.as === true ? saveAsButton : saveButton
      button.current?.focus({ preventScroll: true })
    }
    if (d.type === 'edit-history') move(d.forward === true)
    if (busy || discard || typeof d.field !== 'number') return
    const f = fields.find((f) => f.start === d.field)
    if (!f) return
    if (d.type === 'edit-select' && Number.isInteger(d.start) && Number.isInteger(d.end)) {
      setFocus({ id: f.start, start: Number(d.start), end: Number(d.end) })
    }
    if (d.type === 'edit-box' && (f.kind === 'image' || f.kind === 'video')) {
      const width = Number(d.width),
        height = Number(d.height)
      if (
        Number.isSafeInteger(width) &&
        Number.isSafeInteger(height) &&
        width > 0 &&
        height > 0 &&
        width <= 32768 &&
        height <= 32768
      )
        mediaBoxes.current.set(f.start, { width, height, fit: String(d.fit), intrinsic: Number(d.intrinsic) })
    }
    if (f.kind !== 'text') return
    if (d.type === 'edit-input' && typeof d.value === 'string' && d.value.length <= MAX_HTML) {
      const current = edits.get(f.start) ?? { value: f.value }
      if (current.value === d.value) return
      skipReload.current = true
      change(f.start, retype(current, d.value), true)
    }
    if (d.type === 'edit-format' && active === f) {
      if (d.format === 'b') format('bold')
      if (d.format === 'i') format('italic')
      if (d.format === 'u') format('underline')
    }
  }
  const tooLarge = useMemo(() => new TextEncoder().encode(html).length > MAX_HTML, [html])
  const count = meta?.steps.length || 1
  const dirty = html !== (saved?.html ?? original)
  const requestClose = () => {
    if (!busy) dirty ? setDiscard(true) : close()
  }
  function fail(e: unknown) {
    const key = ('error.' + (e as { code?: string })?.code) as MessageKey
    setError(t(key) === key ? t('error.unknown') : t(key))
  }

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    let live = true
    editableSource(item.path).then(
      (s) => {
        if (!live) return releaseEdit(s.session)
        session.current = s.session
        setOriginal(s.html)
      },
      (e) => {
        if (live) fail(e)
      },
    )
    return () => {
      live = false
      if (session.current) releaseEdit(session.current)
      session.current = undefined
      el.close()
    }
  }, [item.path])
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (skipReload.current) {
      skipReload.current = false
      return
    }
    if (!html || tooLarge) return
    const delay = setTimeout(() => refresh((v) => v + 1), 140)
    return () => clearTimeout(delay)
  }, [edits, original, tooLarge])
  useEffect(() => {
    if (!revision || !html || tooLarge) return
    let live = true
    let opened: DeckHandle | undefined
    const delay = setTimeout(async () => {
      try {
        const marked = withBackground(applyChanges(source.base, fields, edits, true), settings)
        const at = /<head(?:\s[^>]*)?>/i.exec(marked)
        const pos = at ? at.index + at[0].length : 0
        opened = await openDeckSource(marked.slice(0, pos) + tools + marked.slice(pos), session.current)
        if (live) setHandle(opened)
        else await closeDeck(opened)
      } catch (e) {
        if (live) fail(e)
      }
    }, 0)
    return () => {
      live = false
      clearTimeout(delay)
      if (opened) void closeDeck(opened)
    }
  }, [revision])

  function change(id: number, next?: Change, typing = false) {
    if (busy || discard) return
    const updated = new Map(edits)
    if (next && (next.marks?.length || fields.find((f) => f.start === id)?.value !== next.value)) updated.set(id, next)
    else updated.delete(id)
    setHistory(record(history, updated, id, step, typing))
    setError('')
  }
  function move(forward: boolean) {
    if (busy || discard) return
    const target = travel(history, forward)
    if (!target) return
    skipReload.current = false
    setStep(target.step)
    if (target.id < 0) {
      showList(false)
      showBackground(true)
      setAllPages(target.id === -1)
      setFocus(undefined)
    } else setFocus({ id: target.id, start: 0, end: 0 })
    setHistory(target.history)
    setError('')
  }
  async function save(saveAs: boolean) {
    if (!original || busy || discard || (!importing && !saveAs && !dirty) || tooLarge) return
    setBusy(true)
    setError('')
    try {
      const dest = await saveEdit(path, saved?.html ?? original, html, saveAs, importing, session.current!)
      if (dest) {
        setSaved({ path: dest, html })
        setHistory((h) => ({ ...h, group: undefined }))
        done(dest)
      }
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  const command = useRef({ save, move })
  command.current = { save, move }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.isComposing || !e.isTrusted) return
      const k = e.key.toLowerCase()
      if (!['s', 'z', 'y'].includes(k)) return
      e.preventDefault()
      if (k === 's' && (e.target === saveButton.current || e.target === saveAsButton.current)) return
      if (k === 's') void command.current.save(e.shiftKey)
      else command.current.move(k === 'y' || e.shiftKey)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (!inTauri) return
    let menu: ReturnType<typeof editMenu> | undefined
    const timer = setTimeout(() => {
      menu = editMenu(t('edit.title'), [
        { text: t('edit.save'), accelerator: 'CmdOrCtrl+S', action: () => void command.current.save(false) },
        { text: t('edit.saveAs'), accelerator: 'CmdOrCtrl+Shift+S', action: () => void command.current.save(true) },
        { text: t('edit.undo'), accelerator: 'CmdOrCtrl+Z', action: () => command.current.move(false) },
        { text: t('edit.redo'), accelerator: 'CmdOrCtrl+Shift+Z', action: () => command.current.move(true) },
        ...(!isMac ? [{ text: t('edit.redo'), accelerator: 'Ctrl+Y', action: () => command.current.move(true) }] : []),
      ])
    }, 0)
    return () => {
      clearTimeout(timer)
      void menu?.then((dispose) => dispose()).catch(console.error)
    }
  }, [])
  function replace(file: File | null, id: number, k: Exclude<FieldKind, 'text'>) {
    pick(file, k, (value, filename) =>
      change(id, { value, filename, box: edits.get(id)?.box ?? mediaBoxes.current.get(id) }),
    )
  }
  const pick: Pick = async (file, k, selected) => {
    if (!session.current || busy) return
    if (file && !accept[k].split(',').includes(file.type)) return setError(t('edit.badMedia'))
    setBusy(true)
    try {
      const media = await addMedia(session.current, file, k)
      if (media) selected(media.value, media.filename)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  const onSaveKeyUp = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!e.isTrusted || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return
    e.preventDefault()
    void save(e.shiftKey)
  }
  const filtered = fields.filter((f) => f.kind === kind)
  return (
    <dialog
      className="quick-edit"
      ref={dialog}
      aria-label={t('edit.title')}
      onCancel={(e) => {
        e.preventDefault()
        if (discard) setDiscard(false)
        else requestClose()
      }}
    >
      <header>
        <strong>{t('edit.title')}</strong>
        <span>
          {fileName}
          {dirty ? ' •' : ''}
        </span>
        <button
          className="button"
          aria-pressed={background}
          onClick={() => {
            showBackground(!background)
            showList(false)
          }}
        >
          {t('edit.bgTitle')}
        </button>
        <button
          className="button"
          aria-pressed={list}
          onClick={() => {
            showList(!list)
            showBackground(false)
          }}
        >
          {t('edit.list')}
        </button>
        <button
          className="button"
          title={isMac ? '⌘Z' : 'Ctrl+Z'}
          disabled={!past.length || busy || discard}
          onClick={() => move(false)}
        >
          ↶ {t('edit.undo')}
        </button>
        <button
          className="button"
          title={isMac ? '⇧⌘Z' : 'Ctrl+Y'}
          disabled={!future.length || busy || discard}
          onClick={() => move(true)}
        >
          ↷ {t('edit.redo')}
        </button>
      </header>
      <div className="qe-tools" inert={busy || discard}>
        {active?.kind === 'text' ? (
          <>
            <div className="qe-format">
              {controls.map((key, i) => (
                <button
                  key={key}
                  title={t(`edit.${key}`)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => format(key)}
                >
                  {['B', 'I', 'U'][i]}
                </button>
              ))}
              {swatches.map((c) => (
                <button
                  key={c}
                  className="qe-color"
                  style={{ background: c }}
                  title={c}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => format('color', c)}
                />
              ))}
              <input type="color" title={t('edit.color')} onChange={(e) => format('color', e.target.value)} />
            </div>
          </>
        ) : active ? (
          <label className="button primary">
            {t(
              active.kind === 'image'
                ? 'edit.imageFile'
                : active.kind === 'audio'
                  ? 'edit.audioFile'
                  : 'edit.videoFile',
            )}
            <input
              type="file"
              accept={accept[active.kind]}
              onClick={(e) => {
                if (inTauri && active.kind !== 'text') {
                  e.preventDefault()
                  replace(null, active.start, active.kind)
                }
              }}
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f && active.kind !== 'text') replace(f, active.start, active.kind)
                e.target.value = ''
              }}
            />
          </label>
        ) : (
          <span>{t('edit.select')}</span>
        )}
        {active && edits.has(active.start) && (
          <button className="button" onClick={() => change(active.start)}>
            {t('edit.reset')}
          </button>
        )}
      </div>
      <div inert={busy || discard} className={'qe-work' + (list || background ? '' : ' canvas-only')}>
        <section className="qe-left">
          <div className="qe-preview" style={{ aspectRatio: fixed ? fixed.width / fixed.height : 16 / 9 }}>
            {handle && (
              <DeckFrame
                src={handle.src}
                srcdoc={handle.srcdoc}
                preview
                editing
                index={Math.min(step, count - 1)}
                canvas={fixed}
                title={item.name}
                onMessage={message}
              />
            )}
          </div>
          <nav>
            <button
              className="button"
              disabled={!step}
              onClick={() => {
                setStep(step - 1)
                setFocus(undefined)
              }}
            >
              ←
            </button>
            <span>{t('presenter.progress', { step: step + 1, total: count })}</span>
            <button
              className="button"
              disabled={step >= count - 1}
              onClick={() => {
                setStep(step + 1)
                setFocus(undefined)
              }}
            >
              →
            </button>
          </nav>
        </section>
        {background && (
          <BackgroundPanel
            page={editablePage}
            scope={scope}
            onScope={setAllPages}
            settings={settings}
            pick={pick}
            resolveMedia={resolveMedia}
            update={(next, merge) => change(backgroundKey(scope), { value: '', background: next }, merge)}
          />
        )}
        {list && (
          <fieldset disabled={busy}>
            <Segmented
              label={t('edit.title')}
              value={kind}
              onChange={setKind}
              options={types.map((k) => ({ value: k, label: t(`edit.${k}`) }))}
            />
            <div className="qe-list" key={kind}>
              {!filtered.length && <p>{t('edit.none')}</p>}
              {filtered.map((f, i) => {
                const edit = edits.get(f.start)
                const current = edit ?? { value: f.value }
                return (
                  <div
                    className="qe-item"
                    key={f.start}
                    onFocus={() => {
                      if (f.page && meta && meta.steps[step]?.page !== f.page) {
                        const target = meta.steps.findIndex((s, j) => (s.page ?? j + 1) === f.page)
                        if (target >= 0) setStep(target)
                      }
                    }}
                  >
                    <div className="qe-caption">
                      {t(`edit.${kind}`)} {i + 1} {f.page > 0 && ' · ' + t('edit.page', { page: f.page })}
                      {edit && <button onClick={() => change(f.start)}>{t('edit.reset')}</button>}
                    </div>
                    {kind === 'text' ? (
                      <TextField current={current} update={(v, typing) => change(f.start, v, typing)} />
                    ) : (
                      <div className="qe-media">
                        {resolveMedia(current.value) &&
                          (kind === 'image' ? (
                            <img src={resolveMedia(current.value)} alt="" />
                          ) : kind === 'audio' ? (
                            <audio src={resolveMedia(current.value)} controls />
                          ) : (
                            <video src={resolveMedia(current.value)} controls muted playsInline />
                          ))}
                        <span>
                          {current.filename ||
                            (/^[0-9a-f]{64}\.[a-z0-9]+$/.test(f.label) ? f.label.slice(65).toUpperCase() : f.label)}
                        </span>
                        <label className="button">
                          {t('edit.replace')}
                          <input
                            type="file"
                            accept={accept[kind]}
                            onClick={(e) => {
                              if (inTauri) {
                                e.preventDefault()
                                replace(null, f.start, kind)
                              }
                            }}
                            onChange={(e) => {
                              const file = e.target.files?.[0]
                              if (file) replace(file, f.start, kind)
                              e.target.value = ''
                            }}
                          />
                        </label>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </fieldset>
        )}
      </div>
      <footer>
        {discard ? (
          <>
            <span>{t('edit.discardHint')}</span>
            <button className="button" onClick={() => setDiscard(false)}>
              {t('edit.continue')}
            </button>
            <button className="button" onClick={close}>
              {t('edit.discard')}
            </button>
          </>
        ) : (
          <>
            <span role="status" className={tooLarge || error ? 'qe-error' : ''}>
              {tooLarge
                ? t('edit.limit')
                : error || (saved && !dirty ? t('edit.saved') : importing ? t('edit.import') : t('edit.hint'))}
            </span>
            <button className="button" onClick={requestClose} disabled={busy}>
              {t('settings.done')}
            </button>
            <button
              className="button"
              ref={saveAsButton}
              onKeyUp={onSaveKeyUp}
              title={isMac ? '⇧⌘S' : 'Ctrl+Shift+S'}
              disabled={!original || busy || tooLarge}
              onClick={() => save(true)}
            >
              {t('edit.saveAs')}
            </button>
            <button
              className="button primary"
              ref={saveButton}
              onKeyUp={onSaveKeyUp}
              title={isMac ? '⌘S' : 'Ctrl+S'}
              disabled={!original || (!importing && !dirty) || busy || tooLarge}
              onClick={() => save(false)}
            >
              {t('edit.save')}
            </button>
          </>
        )}
      </footer>
    </dialog>
  )
}

function TextField({ current, update }: { current: Change; update: (change: Change, typing?: boolean) => void }) {
  const { t } = usePrefs()
  const ref = useRef<HTMLTextAreaElement>(null)
  function style(k: keyof Style, color?: string) {
    const el = ref.current!
    update(paint(current, el.selectionStart, el.selectionEnd, k, color))
  }
  return (
    <>
      <textarea
        ref={ref}
        value={current.value}
        rows={Math.min(6, Math.max(2, Math.ceil(current.value.length / 17)))}
        onChange={(e) => update(retype(current, e.target.value), true)}
        onKeyDown={(e) => {
          const key = ({ b: 'bold', i: 'italic', u: 'underline' } as const)[e.key.toLowerCase() as 'b' | 'i' | 'u']
          if ((e.metaKey || e.ctrlKey) && key) {
            e.preventDefault()
            style(key)
          }
        }}
      />
      <div className="qe-format">
        {(['bold', 'italic', 'underline'] as const).map((k, i) => (
          <button key={k} onMouseDown={(e) => e.preventDefault()} title={t(`edit.${k}`)} onClick={() => style(k)}>
            {['B', 'I', 'U'][i]}
          </button>
        ))}
        {['#ffb642', '#f36d72', '#59cbb4', '#478aff'].map((color) => (
          <button
            key={color}
            className="qe-color"
            style={{ background: color }}
            title={color}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => style('color', color)}
          />
        ))}
        <input type="color" title={t('edit.color')} onChange={(e) => style('color', e.target.value)} />
      </div>
    </>
  )
}
