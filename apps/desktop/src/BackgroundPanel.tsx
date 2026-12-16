import { inTauri } from './native'
import { usePrefs } from './prefs'
import { Segmented } from './Settings'
import type { Background, Fill, Settings } from './backgrounds'

export const accept = {
  image: 'image/png,image/jpeg,image/webp,image/gif,image/avif',
  video: 'video/mp4,video/webm',
  audio: 'audio/mpeg,audio/mp4,audio/x-m4a,audio/aac,audio/ogg,audio/wav,audio/x-wav,audio/webm',
}
export type MediaKind = keyof typeof accept
export type Pick = (file: File | null, k: MediaKind, selected: (url: string, filename?: string) => void) => void
const presets = [
  ['#091323', '#214784'],
  ['#1a1040', '#845bc6'],
  ['#073433', '#14877a'],
  ['#882750', '#ff8c4d'],
  ['#f5f1e8', '#ddc7a5'],
]
export function BackgroundPanel({
  page,
  scope,
  onScope,
  settings,
  pick,
  resolveMedia,
  update,
}: {
  page: number
  scope: number
  onScope: (all: boolean) => void
  settings: Settings
  pick: Pick
  resolveMedia: (url: string) => string | undefined
  update: (next: Background, merge?: boolean) => void
}) {
  const { t } = usePrefs()
  const own = settings[scope] ?? {}
  const fill = own.fill ?? settings[0]?.fill
  const music = own.music ?? settings[0]?.music
  const set = (fill?: Fill, merge = false) => update({ ...own, fill }, merge)
  const choose = (file: File | null, k: MediaKind) =>
    pick(file, k, (src) =>
      k === 'audio' ? update({ ...own, music: { src, volume: music?.volume ?? 35 } }) : set({ kind: k, src }),
    )
  const file = (k: MediaKind, label: string) => (
    <label className="button qe-upload">
      {label}
      <input
        type="file"
        accept={accept[k]}
        onClick={(e) => {
          if (inTauri) {
            e.preventDefault()
            choose(null, k)
          }
        }}
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) choose(f, k)
          e.target.value = ''
        }}
      />
    </label>
  )
  const from = fill?.kind === 'solid' || fill?.kind === 'gradient' ? fill.from : presets[0][0]
  return (
    <fieldset className="qe-bg">
      {page > 0 && (
        <Segmented
          label={t('edit.scope')}
          value={scope ? 'page' : 'all'}
          onChange={(v) => onScope(v === 'all')}
          options={[
            { value: 'page', label: t('edit.page', { page }) },
            { value: 'all', label: t('edit.allPages') },
          ]}
        />
      )}
      <div className="qe-list">
        <div className="qe-caption">
          <strong>{t('edit.background')}</strong>
          {own.fill && <button onClick={() => set()}>{t('edit.reset')}</button>}
        </div>
        <div className="qe-bg-options">
          <button className="button" aria-pressed={fill?.kind === 'solid'} onClick={() => set({ kind: 'solid', from })}>
            {t('edit.solid')}
          </button>
          <button
            className="button"
            aria-pressed={fill?.kind === 'gradient'}
            onClick={() => set({ kind: 'gradient', from, to: presets[0][1], angle: 135 })}
          >
            {t('edit.gradient')}
          </button>
          {file('image', t('edit.image'))}
          {file('video', t('edit.video'))}
        </div>
        <div className="qe-presets">
          {presets.map(([a, b]) => (
            <button
              key={a}
              title={a + ' → ' + b}
              style={{ background: 'linear-gradient(135deg,' + a + ',' + b + ')' }}
              onClick={() =>
                set(
                  fill?.kind === 'solid'
                    ? { kind: 'solid', from: a }
                    : { kind: 'gradient', from: a, to: b, angle: 135 },
                )
              }
            />
          ))}
        </div>
        {(fill?.kind === 'solid' || fill?.kind === 'gradient') && (
          <div className="qe-pickers">
            <label>
              <input
                type="color"
                title={t('edit.from')}
                value={fill.from}
                onChange={(e) => set({ ...fill, from: e.target.value }, true)}
              />
              {fill.from}
            </label>
            {fill.kind === 'gradient' && (
              <>
                <span>→</span>
                <label>
                  <input
                    type="color"
                    title={t('edit.to')}
                    value={fill.to}
                    onChange={(e) => set({ ...fill, to: e.target.value }, true)}
                  />
                  {fill.to}
                </label>
              </>
            )}
          </div>
        )}
        {fill?.kind === 'gradient' && (
          <label className="qe-slider">
            {t('edit.angle')}
            <input
              type="range"
              min={0}
              max={360}
              value={fill.angle}
              onChange={(e) => set({ ...fill, angle: e.target.valueAsNumber }, true)}
            />
            <output>{fill.angle}°</output>
          </label>
        )}
        {fill?.kind === 'image' && <img className="qe-bg-file" src={resolveMedia(fill.src)} alt={t('edit.image')} />}
        {fill?.kind === 'video' && (
          <video className="qe-bg-file" src={resolveMedia(fill.src)} controls muted playsInline />
        )}
        <div className="qe-caption qe-music">
          <strong>{t('edit.music')}</strong>
          {own.music && <button onClick={() => update({ ...own, music: undefined })}>{t('edit.reset')}</button>}
        </div>
        <div className="qe-bg-row">
          {file('audio', t(music?.src ? 'edit.audioFile' : 'edit.addMusic'))}
          {music?.src && (
            <button
              className="button"
              onClick={() =>
                update({ ...own, music: scope && settings[0]?.music ? { src: '', volume: 35 } : undefined })
              }
            >
              {t('edit.remove')}
            </button>
          )}
        </div>
        {music?.src && (
          <>
            <audio
              controls
              src={resolveMedia(music.src)}
              ref={(el) => {
                if (el) el.volume = music.volume / 100
              }}
            />
            <label className="qe-slider">
              {t('edit.level')}
              <input
                type="range"
                min={0}
                max={100}
                value={music.volume}
                onChange={(e) => update({ ...own, music: { ...music, volume: e.target.valueAsNumber } }, true)}
              />
              <output>{music.volume}%</output>
            </label>
          </>
        )}
        <small>{t('edit.bgHelp')}</small>
      </div>
    </fieldset>
  )
}
