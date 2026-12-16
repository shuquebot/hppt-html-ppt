import type { Edits } from './patchDeck'

type Snapshot = { edits: Edits; step: number; id: number }
type Group = { id: number; step: number; time: number }
export type History = { edits: Edits; past: Snapshot[]; future: Snapshot[]; group?: Group }

export function begin(): History {
  return { edits: new Map(), past: [], future: [] }
}

// One burst of typing in the same field is one undo. Media replacements and
// formatting are separate actions even when performed in quick succession.
export function record(h: History, edits: Edits, id: number, step: number, typing: boolean): History {
  const time = Date.now()
  const merge = typing && h.group?.id === id && h.group.step === step && time - h.group.time < 850
  return {
    edits,
    past: merge ? h.past : [...h.past.slice(-29), { edits: h.edits, id, step }],
    future: [],
    group: typing ? { id, step, time } : undefined,
  }
}

export function travel(h: History, forward: boolean) {
  const from = forward ? h.future : h.past
  const to = forward ? h.past : h.future
  const target = from.at(-1)
  if (!target) return
  const shortened = from.slice(0, -1)
  const extended = [...to, { ...target, edits: h.edits }]
  const history: History = {
    edits: target.edits,
    past: forward ? extended : shortened,
    future: forward ? shortened : extended,
  }
  return { history, step: target.step, id: target.id }
}
