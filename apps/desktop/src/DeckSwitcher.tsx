// Select first, then explicitly put the selected deck on screen.
import { useEffect, useRef, useState } from 'react'
import { usePrefs } from './prefs'
import { CloseIcon, LockIcon, OpenIcon } from './icons'
import { useThumbnail } from './thumbs'
import { SAMPLE_PATH } from './samples'

export interface SwitchableDeck {
  path: string
  name: string
  needsPassword: boolean
  password?: string
}

function Cover({ deck, position }: { deck: SwitchableDeck; position: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  const url = useThumbnail(ref, deck.path, deck.needsPassword || deck.path === SAMPLE_PATH, deck.password)
  return (
    <span ref={ref} className="switcher-cover tabular" aria-hidden>
      {url ? <img src={url} alt="" /> : deck.needsPassword ? <LockIcon /> : String(position).padStart(2, '0')}
    </span>
  )
}

export function DeckSwitcher({
  decks, current, loading, error, onSwitch, onAdd, onClose, onCancel,
}: {
  decks: SwitchableDeck[]
  current: string
  loading: string | null
  error: string | null
  onSwitch: (deck: SwitchableDeck) => void
  onAdd?: () => Promise<string | undefined>
  onClose: () => void
  onCancel: () => void
}) {
  const { t } = usePrefs()
  const [selected, setSelected] = useState<string | null>(null)
  const list = useRef<HTMLOListElement>(null)
  const active = decks.findIndex((d) => d.path === current)
  const asking = selected ?? loading
  const selection = decks.findIndex((d) => d.path === asking)
  useEffect(() => {
    list.current?.children[selection < 0 ? active : selection]?.scrollIntoView({ block: 'nearest' })
  }, [active, selection, loading, error])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open], .menu, .show-remote:not([hidden])')) return
      if (e.key === 'Escape' && asking) {
        setSelected(null)
        onCancel()
      } else if (!loading && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const from = selection < 0 ? active : selection
        const i = Math.min(decks.length - 1, Math.max(0, from + (e.key === 'ArrowDown' ? 1 : -1)))
        setSelected(decks[i]?.path ?? null)
        if (e.target instanceof HTMLButtonElement) e.target.blur()
      } else if (e.key === 'Enter' && asking && !(e.target instanceof HTMLButtonElement)) {
        const d = decks[selection]
        if (!loading && d && d.path !== current && !d.needsPassword && !e.repeat) onSwitch(d)
      } else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [active, selection, decks, current, asking, loading, onCancel, onSwitch])

  return (
    <aside className="switcher" aria-label={t('switcher.title')}>
      <header className="switcher-head">
        <h2>{t('switcher.title')}</h2>
        <button className="hud-button" onClick={onClose} aria-label={t('switcher.close')} title={t('switcher.close')}>
          <CloseIcon size={20} />
        </button>
      </header>
      <ol className="switcher-list" ref={list}>
        {decks.map((d, i) => {
          const live = d.path === current
          const chosen = asking === d.path
          const label = live ? 'switcher.now' : d.needsPassword ? 'switcher.locked'
            : i === active + 1 ? 'switcher.next' : null
          return (
            <li key={d.path} className={'switcher-item' + (live ? ' current' : '') + (chosen ? ' asking' : '')}>
              <button className="switcher-row" aria-current={live || undefined} aria-expanded={chosen}
                disabled={!!loading} title={d.path} onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSelected(live || chosen ? null : d.path)}>
                <Cover deck={d} position={i + 1} />
                <span className="switcher-info">
                  <span className="switcher-name">{d.name}</span>
                  {label && <span className="switcher-status">{t(label)}</span>}
                </span>
              </button>
              {chosen && !live && !d.needsPassword && (
                <div className="switcher-actions">
                  <button onClick={() => { setSelected(null); onCancel() }}>{t('common.cancel')}</button>
                  <button className="primary" disabled={!!loading} onClick={() => onSwitch(d)}
                    aria-label={t('switcher.confirm', { name: d.name })}>
                    {t(loading ? 'present.loading' : 'switcher.switch')}
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ol>
      {error && <p className="switcher-error" role="alert">{error}</p>}
      {onAdd && <button className="switcher-add" disabled={!!loading} onClick={async () => {
        const path = await onAdd()
        if (path && path !== current) setSelected(path)
      }}><OpenIcon />{t('switcher.add')}</button>}
    </aside>
  )
}
