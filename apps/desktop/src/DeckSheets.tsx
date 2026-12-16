// Dialogs for one deck: exporting it (optionally with a password) and unlocking a
// password-protected deck before presenting.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { MessageKey } from '@hppt/ui/i18n'
import { usePrefs } from './prefs'
import { DeckOpenError, exportDeck, type ExportFormat } from './native'
import { LockIcon } from './icons'
import { Segmented } from './Settings'
import type { ShelfItem } from './shelf'

const MIN_PASSWORD = 4

/** Modal frame shared by the deck dialogs: focus, Escape, click outside. */
function Dialog({ label, onClose, children, className = '' }: { label: string; onClose: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const first = ref.current?.querySelector<HTMLElement>('input:not([disabled]), button.primary')
    ;(first ?? ref.current)?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      previous?.focus()
    }
  }, [onClose])
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'sheet dialog ' + className} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref}>
        {children}
      </div>
    </div>
  )
}

function errorText(t: ReturnType<typeof usePrefs>['t'], code: string) {
  const key = `error.${code}` as MessageKey
  return t(key) === key ? t('error.unknown') : t(key)
}

export function ExportSheet({
  item,
  protect: protectInitially,
  knownPassword,
  onClose,
  onDone,
  onSourcePassword,
}: {
  item: ShelfItem
  protect: boolean
  /** Password of a locked deck, if the user entered it this session. */
  knownPassword?: string
  onClose: () => void
  onDone: (file: string) => void
  onSourcePassword: (password: string) => void
}) {
  const { t } = usePrefs()
  const [format, setFormat] = useState<ExportFormat>('hppt')
  const [protect, setProtect] = useState(protectInitially)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [source, setSource] = useState('')
  const [needSource, setNeedSource] = useState(Boolean(item.locked && !knownPassword))
  const [sourceWrong, setSourceWrong] = useState(false)
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const encrypt = format === 'hppt' && protect
  const tooShort = encrypt && password.length < MIN_PASSWORD
  const mismatch = encrypt && confirm !== password
  const invalid = tooShort || mismatch || (needSource && !source)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (invalid || busy) return
    setBusy(true)
    setError('')
    const sourcePassword = needSource ? source : knownPassword
    try {
      const file = await exportDeck({
        path: item.path,
        sourcePassword,
        format,
        password: encrypt ? password : undefined,
        suggestedName: item.name,
        dialogTitle: t('export.saveTitle'),
      })
      if (needSource) onSourcePassword(source)
      if (file) onDone(file)
      else setBusy(false)
    } catch (err) {
      setBusy(false)
      const code = err instanceof DeckOpenError ? err.code : 'unknown'
      if (code === 'wrong_password' || code === 'password_required') {
        setNeedSource(true)
        setSourceWrong(code === 'wrong_password')
      } else setError(errorText(t, code))
    }
  }

  return (
    <Dialog label={t('export.title', { name: item.name })} onClose={onClose} className="export-sheet">
      <form onSubmit={submit} noValidate>
        <div className="dialog-head">
          <h2>{t('export.title', { name: item.name })}</h2>
        </div>
        <div className="dialog-body">
          {needSource && (
            <div className="field-group">
              <p className="field-note">
                <LockIcon size={14} /> {t('export.sourceHint')}
              </p>
              <PasswordField
                label={t('export.sourcePassword')}
                value={source}
                onChange={(v) => {
                  setSource(v)
                  setSourceWrong(false)
                }}
                error={sourceWrong ? t('unlock.wrong') : ''}
                autoComplete="current-password"
              />
            </div>
          )}

          <div className="field-row">
            <span className="field-label">{t('export.format')}</span>
            <Segmented<ExportFormat>
              label={t('export.format')}
              value={format}
              onChange={setFormat}
              options={[
                { value: 'hppt', label: t('export.hppt') },
                { value: 'html', label: t('export.html') },
              ]}
            />
          </div>
          <p className="field-hint">{t(format === 'hppt' ? 'export.formatHint.hppt' : 'export.formatHint.html')}</p>

          <label className={'field-row toggle-row' + (format !== 'hppt' ? ' disabled' : '')}>
            <span className="field-label">{t('export.protect')}</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={encrypt}
              disabled={format !== 'hppt'}
              onChange={(e) => setProtect(e.target.checked)}
            />
          </label>

          {encrypt && (
            <div className="field-group reveal">
              <PasswordField
                label={t('export.password')}
                value={password}
                onChange={setPassword}
                error={touched && tooShort ? t('export.tooShort') : ''}
                autoComplete="new-password"
              />
              <PasswordField
                label={t('export.confirm')}
                value={confirm}
                onChange={setConfirm}
                error={touched && !tooShort && mismatch ? t('export.mismatch') : ''}
                autoComplete="new-password"
              />
              <p className="field-warning">{t('export.warning')}</p>
            </div>
          )}
          {item.locked && !encrypt && <p className="field-hint">{t('export.unprotected')}</p>}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="dialog-foot">
          <button type="button" className="button" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? t('export.busy') : t('export.action')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function UnlockSheet({
  item,
  wrong,
  onCancel,
  onUnlock,
}: {
  item: ShelfItem
  wrong: boolean
  onCancel: () => void
  onUnlock: (password: string) => void
}) {
  const { t } = usePrefs()
  const [password, setPassword] = useState('')
  const [shake, setShake] = useState(wrong)
  useEffect(() => {
    if (!shake) return
    const timer = setTimeout(() => setShake(false), 400)
    return () => clearTimeout(timer)
  }, [shake])

  return (
    <Dialog label={t('unlock.title', { name: item.name })} onClose={onCancel} className={'unlock-sheet' + (shake ? ' shake' : '')}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (password) onUnlock(password)
        }}
      >
        <div className="dialog-body unlock-body">
          <div className="unlock-icon" aria-hidden>
            <LockIcon size={28} />
          </div>
          <h2>{t('unlock.title', { name: item.name })}</h2>
          <p>{t('unlock.body')}</p>
          <PasswordField
            label={t('export.password')}
            hideLabel
            value={password}
            onChange={setPassword}
            error={wrong ? t('unlock.wrong') : ''}
            autoComplete="current-password"
          />
        </div>
        <div className="dialog-foot">
          <button type="button" className="button" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="button primary" disabled={!password}>
            {t('unlock.open')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function PasswordField({
  label,
  value,
  onChange,
  error,
  autoComplete,
  hideLabel,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  error: string
  autoComplete: string
  hideLabel?: boolean
}) {
  return (
    <label className={'field' + (error ? ' invalid' : '')}>
      <span className={hideLabel ? 'visually-hidden' : 'field-label'}>{label}</span>
      <input
        type="password"
        className="text-input"
        value={value}
        placeholder={hideLabel ? label : undefined}
        autoComplete={autoComplete}
        spellCheck={false}
        aria-invalid={Boolean(error)}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </label>
  )
}
