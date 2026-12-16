// Presentational panel for the phone remote: QR code, address, pairing code, connected phones.
// State and actions come from the caller (see remote.ts).
import { useEffect, useRef, useState } from 'react'
import { ChevronRightIcon, CloseIcon } from './icons'
import { copyText } from './clipboard'
import { shortcut } from './native'
import { usePrefs } from './prefs'
import type { RemoteStatus } from './remote'
import './remote.css'

export function RemotePanel({
  status,
  onClose,
  onStart,
  onStop,
  error,
}: {
  status: RemoteStatus
  onClose: () => void
  /** Shown when the remote is not running. */
  onStart?: () => void
  onStop: () => void
  /** A RemoteError code from startRemote, such as "no_network". */
  error?: string | null
}) {
  const { t } = usePrefs()

  const [selected, setSelected] = useState('')
  const header = (
    <header className="remote-header">
      <h2 id="remote-title" className="remote-title">{t('remote.title')}</h2>
      <button type="button" className="icon-button remote-close" onClick={onClose}
        aria-label={t('remote.close')} title={`${t('remote.close')} (Esc)`}>
        <CloseIcon size={22} strokeWidth={2} />
      </button>
    </header>
  )
  if (!status.running || !status.url || !status.code) {
    return (
      <section className="remote-panel" aria-labelledby="remote-title">
        {header}
        <p className="remote-text">{t('remote.startBody')}</p>
        {error && (
          <p className="remote-error" role="alert">
            {t(error === 'no_network' || error === 'bind_failed' ? `remote.error.${error}` : 'remote.error.bind_failed')}
          </p>
        )}
        {onStart && (
          <button className="button primary large" onClick={onStart}>
            {t('remote.start')}
          </button>
        )}
      </section>
    )
  }

  const urls = [...new Set([status.url, ...status.alternatives].filter(Boolean))]
  const url = urls.includes(selected) ? selected : status.url
  const svg = url === status.url ? status.qr_svg : status.alternative_qrs[url]
  const qr = svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null

  return (
    <section className="remote-panel" aria-labelledby="remote-title">
      {header}
      <p className="remote-text">{t('remote.scan')}</p>
      {qr && <img className="remote-qr" src={qr} alt={t('remote.qr')} width={200} height={200} />}
      <div className="remote-code tabular" aria-label={`${t('remote.code')}: ${status.code.split('').join(' ')}`}>
        {status.code}
      </div>
      <p className="remote-phones" aria-live="polite">
        <span className={'remote-dot' + (status.phones > 0 ? ' on' : '')} aria-hidden="true" />
        {t('remote.phones', { count: status.phones })}
      </p>
      <div className="remote-link">
        {urls.length > 1 && (
          <label className="remote-picker" title={t('remote.network')}>
            <ChevronRightIcon size={17} strokeWidth={2} />
            <select aria-label={t('remote.network')} value={url} onChange={(e) => setSelected(e.target.value)}>
              {urls.map((address) => <option key={address} value={address}>{new URL(address).host}</option>)}
            </select>
          </label>
        )}
        <RemoteAddress key={url} url={url} />
      </div>
      <button className="button large" onClick={onStop}>
        {t('remote.stop')}
      </button>
    </section>
  )
}

function RemoteAddress({ url }: { url: string }) {
  const { t } = usePrefs()
  const field = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  useEffect(() => {
    if (status !== 'copied') return
    const timer = setTimeout(() => setStatus('idle'), 2200)
    return () => clearTimeout(timer)
  }, [status])
  return (
    <>
      <input className="remote-url" aria-label={t('remote.address')} title={url} value={url} ref={field}
        readOnly dir="ltr" onFocus={(e) => e.target.select()} />
      <button className="button" type="button" aria-live="polite"
        onClick={async () => setStatus(await copyText(url, field.current) ? 'copied' : 'manual')}>
        {t(status === 'copied' ? 'remote.copied' : 'remote.copy')}
      </button>
      {status === 'manual' && <span role="status">{t('skill.manual', { shortcut: shortcut('C') })}</span>}
    </>
  )
}
