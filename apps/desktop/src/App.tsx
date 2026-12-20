import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { relativeTime } from '@hppt/ui/i18n'
import { canExport, chooseFiles, DeckOpenError, inspectPaths, isMac, onFileDrop, onOpenRequest, shortcut, takeLaunchPaths, inTauri, openWebsite, website } from './native'
import { usePrefs } from './prefs'
import { lastUsed, useShelf, type ShelfItem } from './shelf'
import { EditIcon, DecksIcon, ExportIcon, GuideIcon, LockIcon, MoreIcon, OpenIcon, PlayIcon, SearchIcon, SettingsIcon, TemplatesIcon, ExternalIcon, TrashIcon } from './icons'
import { SkillHelp, type SkillMode } from './SkillHelp'
import { Menu, type MenuEntry } from './Menu'
import { ExportSheet, UnlockSheet } from './DeckSheets'
import { useFlip, useReorder, type Ghost } from './reorder'
import { useThumbnail } from './thumbs'
import { Settings, ShowSetup } from './Settings'
import { Show } from './Show'
import { SAMPLE_PATH } from './samples'
import type { MessageKey } from '@hppt/ui/i18n'

const QuickEdit = lazy(() => import('./QuickEdit'))

interface Toast {
  id: number
  text: string
  action?: { label: string; run: () => void }
}

export function App() {
  const { t } = usePrefs()
  const shelf = useShelf()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [skill, setSkill] = useState<SkillMode | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [preparing, setPreparing] = useState<string | null>(null)
  const [showing, setShowing] = useState<string | null>(null)
  const [allowMic, setAllowMic] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null)
  const [editing, setEditing] = useState<ShelfItem | null>(null)
  const [exporting, setExporting] = useState<{ path: string; protect: boolean } | null>(null)
  const [unlock, setUnlock] = useState<{ path: string; wrong: boolean } | null>(null)
  // Passwords of locked decks, kept in memory for this session only.
  const passwords = useRef(new Map<string, string>())
  const searchRef = useRef<HTMLInputElement>(null)
  const gridRef = useRef<HTMLUListElement>(null)
  const contentRef = useRef<HTMLElement>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const notify = useCallback((text: string, action?: Toast['action']) => {
    setToast({ id: Date.now(), text, action })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(timer)
  }, [toast])

  const addPaths = useCallback(
    async (paths: string[]) => {
      if (!paths.length) return
      const [decks, skipped] = await inspectPaths(paths)
      const duplicates = shelf.add(decks)
      if (decks[0]) setSelected(decks[0].path)
      if (skipped) notify(t('shelf.unsupported', { count: skipped }))
      else if (duplicates.length === 1 && decks.length === 1) notify(t('shelf.duplicate', { name: duplicates[0].name }))
    },
    [shelf, notify, t],
  )

  const openDialog = useCallback(async () => {
    await addPaths(await chooseFiles(t('shelf.open')))
  }, [addPaths, t])

  const removeDeck = useCallback(
    (item: ShelfItem) => {
      const undo = shelf.remove(item.path)
      if (selected === item.path) setSelected(null)
      notify(t('shelf.removed', { name: item.name }), { label: t('shelf.undo'), run: undo })
    },
    [shelf, selected, notify, t],
  )

  const present = useCallback((path: string) => {
    setSkill(null)
    setSettingsOpen(false)
    setMenu(null)
    setPreparing(path)
  }, [])

  const endShow = useCallback(
    (lastStep: number, needsHelp: boolean) => {
      if (showing && showing !== SAMPLE_PATH) shelf.markOpened(showing, lastStep)
      setShowing(null)
      if (needsHelp) notify(t('skill.adaptHint'), { label: t('skill.title'), run: () => setSkill('adapt') })
    },
    [showing, shelf, notify, t],
  )

  const showFailed = useCallback(
    (error: DeckOpenError) => {
      const path = showing
      setShowing(null)
      // A locked deck: ask for its password, then present it.
      if (path && (error.code === 'password_required' || error.code === 'wrong_password')) {
        passwords.current.delete(path)
        shelf.setLocked(path, true)
        setUnlock({ path, wrong: error.code === 'wrong_password' })
        return
      }
      const key = `error.${error.code}` as MessageKey
      notify(t(key) === key ? t('error.unknown') : t(key))
    },
    [showing, shelf, notify, t],
  )

  // Files opened from Finder or the command line: add them, then present the first one.
  const openExternal = useCallback(async () => {
    const paths = await takeLaunchPaths()
    if (!paths.length) return
    const [decks] = await inspectPaths(paths)
    shelf.add(decks)
    if (decks[0] && !showing) present(decks[0].path)
    if (decks.length < paths.length) notify(t('shelf.unsupported', { count: paths.length - decks.length }))
  }, [shelf, present, showing, notify, t])

  const openExternalRef = useRef(openExternal)
  openExternalRef.current = openExternal
  useEffect(() => {
    void openExternalRef.current()
    return onOpenRequest(() => void openExternalRef.current())
  }, [])

  useEffect(
    () =>
      onFileDrop((e) => {
        if (e.type === 'enter') setDragging(true)
        else if (e.type === 'leave') setDragging(false)
        else {
          setDragging(false)
          void addPaths(e.paths)
        }
      }),
    [addPaths],
  )

  // Window-level shortcuts. Menus will take these over once the native menu bar exists.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showing || preparing || skill || editing) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        void openDialog()
      } else if (mod && e.key === ',') {
        e.preventDefault()
        setSettingsOpen(true)
      } else if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openDialog, showing, preparing, skill, editing])

  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase(t.locale)
    return q ? shelf.items.filter((i) => i.name.toLocaleLowerCase(t.locale).includes(q)) : shelf.items
  }, [shelf.items, query, t.locale])

  const empty = shelf.items.length === 0
  const byPath = useMemo(() => new Map(shelf.items.map((i) => [i.path, i])), [shelf.items])
  const savedOrder = useMemo(() => shelf.items.map((i) => i.path), [shelf.items])
  // Reordering works on the whole shelf, so it is off while a search filters it.
  const reorder = useReorder({
    order: savedOrder,
    enabled: !query.trim(),
    onCommit: shelf.reorder,
    gridRef,
    scrollerRef: contentRef,
  })
  const shown = query.trim() ? visible : reorder.order.flatMap((p) => byPath.get(p) ?? [])
  useFlip(gridRef, shown.map((i) => i.path).join('\n'))

  /** Moves the selected deck with Option/Alt + arrow keys. */
  const nudge = useCallback(
    (item: ShelfItem, key: string) => {
      const grid = gridRef.current
      if (!grid || query.trim()) return
      const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length
      const rtl = getComputedStyle(grid).direction === 'rtl'
      const delta = { ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, ArrowUp: -columns, ArrowDown: columns }[key]
      if (!delta) return
      const from = savedOrder.indexOf(item.path)
      const to = Math.max(0, Math.min(savedOrder.length - 1, from + delta))
      if (to === from) return
      const next = savedOrder.filter((p) => p !== item.path)
      next.splice(to, 0, item.path)
      shelf.reorder(next)
    },
    [query, savedOrder, shelf],
  )

  const menuItem = menu ? byPath.get(menu.path) : undefined
  const menuEntries: MenuEntry[] = menuItem
    ? [
        { label: t('shelf.present'), icon: <PlayIcon size={16} />, hint: '↩', run: () => present(menuItem.path) },
        { label: t('edit.title'), icon: <EditIcon size={16} />, disabled: menuItem.locked, run: () => setEditing(menuItem) },
        { label: t('skill.repair'), icon: <GuideIcon size={16} />, run: () => setSkill('adapt') },
        'separator',
        { label: t('menu.export'), icon: <ExportIcon size={16} />, disabled: !canExport, run: () => setExporting({ path: menuItem.path, protect: false }) },
        { label: t('menu.encrypt'), icon: <LockIcon size={16} />, disabled: !canExport, run: () => setExporting({ path: menuItem.path, protect: true }) },
        'separator',
        { label: t('shelf.remove'), icon: <TrashIcon size={16} />, hint: '⌫', destructive: true, run: () => removeDeck(menuItem) },
      ]
    : []
  const exportItem = exporting ? byPath.get(exporting.path) : undefined
  const unlockItem = unlock ? byPath.get(unlock.path) : undefined
  const templateError = () => notify(t('about.openFailed', { url: website.templates }))

  return (
    <div className={'app' + (isMac ? ' mac' : '') + (reorder.dragging ? ' reordering' : '')}>
      <header className="toolbar" data-tauri-drag-region>
        <div className="toolbar-title" data-tauri-drag-region>
          <h1>{t('shelf.title')}</h1>
          {!empty && <span className="toolbar-count tabular">{t('shelf.count', { count: shelf.items.length })}</span>}
        </div>
        <div className="toolbar-actions">
          {!empty && (
            <label className="search">
              <SearchIcon size={16} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                placeholder={t('shelf.search')}
                aria-label={t('shelf.search')}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
              />
            </label>
          )}
          <TemplateLink toolbar onError={templateError} />
          <button className="button" onClick={() => setSkill('create')} aria-haspopup="dialog">
            <GuideIcon size={16} />
            {t('skill.title')}
          </button>
          <button className="button" onClick={openDialog} title={shortcut('O')}>
            <OpenIcon size={16} />
            <span>{t('shelf.open')}</span>
          </button>
          <button
            className="icon-button"
            onClick={() => setSettingsOpen(true)}
            aria-label={t('settings.title')}
            title={`${t('settings.title')} (${shortcut(',')})`}
          >
            <SettingsIcon size={18} />
          </button>
        </div>
      </header>

      <main className="content" ref={contentRef} onClick={() => setSelected(null)}>
        {empty ? (
          <EmptyState onOpen={openDialog} onSample={() => present(SAMPLE_PATH)} onTemplateError={templateError} />
        ) : visible.length === 0 ? (
          <p className="no-results">{t('shelf.noResults', { query: query.trim() })}</p>
        ) : (
          <ul className="grid" role="listbox" aria-label={t('shelf.title')} ref={gridRef}>
            {shown.map((item) => (
              <DeckCard
                key={item.path}
                item={item}
                password={passwords.current.get(item.path)}
                selected={selected === item.path}
                held={reorder.held === item.path}
                menuOpen={menu?.path === item.path}
                onSelect={() => !reorder.shouldIgnoreClick() && setSelected(item.path)}
                onRemove={() => removeDeck(item)}
                onPresent={() => !reorder.shouldIgnoreClick() && present(item.path)}
                onPress={(e) => reorder.pressCard(item.path, e)}
                onNudge={(key) => nudge(item, key)}
                onMenu={(x, y) => {
                  setSelected(item.path)
                  setMenu({ x, y, path: item.path })
                }}
              />
            ))}
          </ul>
        )}
      </main>

      <div className={'drop-veil' + (dragging ? ' on' : '')} aria-hidden={!dragging}>
        <div className="drop-frame">
          <DecksIcon size={28} />
          <span>{t('shelf.drop')}</span>
        </div>
      </div>

      {toast && (
        <div className="toast" role="status" key={toast.id}>
          <span>{toast.text}</span>
          {toast.action && (
            <button
              className="toast-action"
              onClick={() => {
                toast.action!.run()
                setToast(null)
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}

      {reorder.ghost && byPath.get(reorder.ghost.path) && <CardGhost ghost={reorder.ghost} item={byPath.get(reorder.ghost.path)!} password={passwords.current.get(reorder.ghost.path)} />}

      {menu && menuItem && <Menu x={menu.x} y={menu.y} items={menuEntries} label={menuItem.name} onClose={closeMenu} />}

      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} onSample={() => present(SAMPLE_PATH)} />}
      {skill && <SkillHelp initial={skill} onClose={() => setSkill(null)} />}

      {editing && <Suspense fallback={null}><QuickEdit item={editing} close={() => setEditing(null)} done={dest => {
        if (inTauri && !shelf.items.some(i => i.path === dest)) void addPaths([dest])
        window.dispatchEvent(new Event('focus'))
      }} /></Suspense>}

      {exporting && exportItem && (
        <ExportSheet
          key={exporting.path + exporting.protect}
          item={exportItem}
          protect={exporting.protect}
          knownPassword={passwords.current.get(exportItem.path)}
          onClose={() => setExporting(null)}
          onSourcePassword={(pw) => passwords.current.set(exportItem.path, pw)}
          onDone={(file) => {
            setExporting(null)
            notify(t('export.done', { file }))
          }}
        />
      )}

      {unlock && unlockItem && (
        <UnlockSheet
          key={unlock.path + String(unlock.wrong) + Date.now()}
          item={unlockItem}
          wrong={unlock.wrong}
          onCancel={() => setUnlock(null)}
          onUnlock={(pw) => {
            passwords.current.set(unlock.path, pw)
            setUnlock(null)
            setShowing(unlock.path)
          }}
        />
      )}

      {preparing && (
        <ShowSetup
          path={preparing}
          name={preparing === SAMPLE_PATH ? t('shelf.sampleName') : byPath.get(preparing)?.name ?? t('present.deck')}
          onCancel={() => setPreparing(null)}
          onStart={(confirmed) => {
            setAllowMic(confirmed)
            setShowing(preparing)
            setPreparing(null)
          }}
        />
      )}

      {showing && (
        <Show
          path={showing}
          allowMic={allowMic}
          onAdapt={() => setSkill('adapt')}
          password={passwords.current.get(showing)}
          onExit={endShow}
          onFail={showFailed}
          onAdd={async () => {
            const paths = await chooseFiles(t('switcher.add'))
            if (!paths.length) return
            const [decks] = await inspectPaths(paths)
            if (!decks.length) throw new DeckOpenError('unsupported_kind')
            shelf.add(decks)
            setSelected(decks[0].path)
            return decks[0].path
          }}
          decks={shelf.items.map((i) => ({
            path: i.path,
            name: i.name,
            password: passwords.current.get(i.path),
            needsPassword: Boolean(i.locked && !passwords.current.has(i.path)),
          }))}
          onSwitch={(next, lastStep) => {
            if (showing !== SAMPLE_PATH) shelf.markOpened(showing, lastStep)
            setShowing(next)
          }}
        />
      )}
    </div>
  )
}

function TemplateLink({ toolbar, onError }: { toolbar?: boolean; onError: () => void }) {
  const { t } = usePrefs()
  return (
    <a
      className={toolbar ? 'button template-link' : 'link-button template-link'}
      href={website.templates}
      target="_blank"
      rel="noopener noreferrer"
      title={t('shelf.browseTemplates') + ' · hppt.dev'}
      onClick={(event) => {
        if (!inTauri) return
        event.preventDefault()
        void openWebsite('templates').catch(onError)
      }}
    >
      {toolbar && <TemplatesIcon size={16} />}
      {t(toolbar ? 'shelf.templates' : 'shelf.browseTemplates')}
      {!toolbar && <ExternalIcon size={14} />}
    </a>
  )
}

function EmptyState({ onOpen, onSample, onTemplateError }: { onOpen: () => void; onSample: () => void; onTemplateError: () => void }) {
  const { t } = usePrefs()
  return (
    <section className="empty">
      <div className="empty-art" aria-hidden>
        <div className="empty-slide back" />
        <div className="empty-slide mid" />
        <div className="empty-slide front">
          <DecksIcon size={28} />
        </div>
      </div>
      <h2>{t('shelf.empty.title')}</h2>
      <p>{t('shelf.empty.body')}</p>
      <button className="button primary large" onClick={onOpen}>
        {t('shelf.open')}
      </button>
      <p className="empty-hint">{t('shelf.empty.hint', { shortcut: shortcut('O') })}</p>
      <div className="empty-links">
        <button className="link-button" onClick={onSample}>
          {t('shelf.sample')}
        </button>
        <TemplateLink onError={onTemplateError} />
      </div>
    </section>
  )
}

// Restrained cover tones, shown until a deck's thumbnail is ready and when it has none.
const TONES = ['graphite', 'paper', 'ink', 'sand', 'slate'] as const

function toneFor(path: string): (typeof TONES)[number] {
  let h = 0
  for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) >>> 0
  return TONES[h % TONES.length]
}

function DeckCard({
  item,
  password,
  selected,
  held,
  menuOpen,
  onSelect,
  onRemove,
  onPresent,
  onPress,
  onNudge,
  onMenu,
}: {
  item: ShelfItem
  /** A locked deck's password, when known this session. */
  password?: string
  selected: boolean
  /** The card is being dragged: its slot stays open. */
  held: boolean
  menuOpen: boolean
  onSelect: () => void
  onRemove: () => void
  onPresent: () => void
  onPress: (e: ReactPointerEvent<HTMLElement>) => void
  onNudge: (key: string) => void
  onMenu: (x: number, y: number) => void
}) {
  const { t } = usePrefs()
  return (
    <li
      data-path={item.path}
      className={'card' + (selected ? ' selected' : '') + (held ? ' held' : '') + (menuOpen ? ' menu-open' : '')}
      role="option"
      aria-selected={selected}
      tabIndex={0}
      title={item.path}
      onPointerDown={onPress}
      onClick={(e) => {
        e.stopPropagation()
        onSelect()
      }}
      onDoubleClick={onPresent}
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
      onKeyDown={(e) => {
        if (e.altKey && e.key.startsWith('Arrow')) {
          e.preventDefault()
          onNudge(e.key)
        } else if (e.key === 'Backspace' || e.key === 'Delete') onRemove()
        else if (e.key === 'Enter') onPresent()
        else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          onMenu(r.left + 16, r.top + 16)
        }
      }}
    >
      <CardFace item={item} password={password}>
        <button
          className="thumb-present"
          onClick={(e) => {
            e.stopPropagation()
            onPresent()
          }}
        >
          <PlayIcon size={14} />
          {t('shelf.present')}
        </button>
        <button
          className="thumb-more"
          aria-label={t('shelf.more')}
          title={t('shelf.more')}
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation()
            const r = e.currentTarget.getBoundingClientRect()
            onMenu(r.left, r.bottom + 4)
          }}
        >
          <MoreIcon size={16} />
        </button>
      </CardFace>
    </li>
  )
}

/** The visible part of a card, shared by the grid and the dragged ghost. */
function CardFace({ item, password, children }: { item: ShelfItem; password?: string; children?: React.ReactNode }) {
  const { t } = usePrefs()
  const when = relativeTime(t, lastUsed(item))
  const thumbRef = useRef<HTMLDivElement>(null)
  const thumbnail = useThumbnail(thumbRef, item.path, Boolean(item.locked), password)
  // Fade in only a thumbnail that arrives while the card is on screen.
  const [instant] = useState(() => thumbnail !== null)
  const [shown, setShown] = useState<string | null>(null)
  const ready = thumbnail !== null && shown === thumbnail
  return (
    <>
      <div className={'thumb tone-' + toneFor(item.path)} ref={thumbRef}>
        {thumbnail && (
          <img
            className={'thumb-image' + (ready ? ' ready' : '') + (instant ? ' instant' : '')}
            src={thumbnail}
            alt=""
            draggable={false}
            onLoad={() => setShown(thumbnail)}
          />
        )}
        {!ready && <span className="thumb-title">{item.name}</span>}
        {children}
      </div>
      <div className="card-text">
        <span className="card-name">{item.name}</span>
        <span className="card-meta">
          <span className="badge">{t(`kind.${item.kind}`)}</span>
          {item.locked && (
            <span className="lock" title={t('shelf.locked')}>
              <LockIcon size={12} label={t('shelf.locked')} />
            </span>
          )}
          <span>{item.openedAt ? t('shelf.opened', { when }) : t('shelf.added', { when })}</span>
        </span>
      </div>
    </>
  )
}

/** The card lifted under the pointer while reordering. */
function CardGhost({ ghost, item, password }: { ghost: Ghost; item: ShelfItem; password?: string }) {
  return (
    <div
      className={'card-ghost' + (ghost.landing ? ' landing' : '')}
      aria-hidden
      style={{ width: ghost.width, height: ghost.height, transform: `translate(${ghost.x}px, ${ghost.y}px)` }}
    >
      <div className="card-ghost-inner">
        <CardFace item={item} password={password} />
      </div>
    </div>
  )
}
