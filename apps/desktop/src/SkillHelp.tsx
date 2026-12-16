import { useEffect, useRef, useState } from 'react'
import type { Translator } from '@hppt/ui/i18n'
import runtime from '../../../runtime/hppt-runtime.js?raw'
import zh from './skill/zh-CN.txt?raw'
import en from './skill/en.txt?raw'
import { usePrefs } from './prefs'
import { Segmented } from './Settings'
import { copyText } from './clipboard'
import { shortcut } from './native'

export type SkillMode = 'create' | 'adapt'

// Deliberately independent of the current deck, its path, notes and credentials.
function skillText(t: Translator, mode: SkillMode) {
  const task = t(mode === 'create' ? 'skill.createTask' : 'skill.adaptTask')
  const rules = t.locale === 'zh-CN' ? zh : en
  return `# HPPT Skill · window.hppt v1\n\n${task}\n\n${rules}\n<script>\n${runtime}</script>`
}

export function copySkill(t: Translator, mode: SkillMode, field?: HTMLTextAreaElement | null) {
  return copyText(skillText(t, mode), field)
}

export function SkillHelp({ initial, onClose }: { initial: SkillMode; onClose: () => void }) {
  const { t } = usePrefs()
  const [mode, setMode] = useState(initial)
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  const copy = async () => {
    const field = preview.current
    const copied = await copySkill(t, mode, field)
    if (field !== preview.current) return
    setStatus(copied ? 'copied' : 'manual')
  }

  return (
    <dialog className="sheet setup skill-help" ref={dialog} aria-labelledby="skill-title" onCancel={onClose}
      onKeyDown={(e) => e.stopPropagation()}>
      <header className="dialog-head">
        <h2 id="skill-title">{t('skill.title')}</h2>
        <p className="skill-intro">{t('skill.intro')}</p>
      </header>
      <div className="dialog-body">
        <Segmented<SkillMode>
          label={t('skill.mode')}
          value={mode}
          onChange={(next) => { setMode(next); setStatus('idle') }}
          options={[
            { value: 'create', label: t('skill.create') },
            { value: 'adapt', label: t('skill.adapt') },
          ]}
        />
        <p className="field-label">{t(mode === 'create' ? 'skill.createHint' : 'skill.adaptHint')}</p>
        <textarea ref={preview} key={mode} readOnly aria-label={t('skill.preview')} value={skillText(t, mode)} />
        <p className="field-note" role="status">
          {status === 'manual' ? t('skill.manual', { shortcut: shortcut('C') }) : status === 'copied' ? t('skill.copied') : t('skill.private')}
        </p>
      </div>
      <footer className="dialog-foot">
        <button type="button" className="button large" onClick={onClose}>{t('settings.done')}</button>
        <button type="button" className="button primary large" onClick={copy}>{t('skill.copy')}</button>
      </footer>
    </dialog>
  )
}
