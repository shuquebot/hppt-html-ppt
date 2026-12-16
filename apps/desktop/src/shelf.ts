// The deck shelf: decks the user has added on this computer, in the order the user
// arranged them. New decks go to the front; presenting a deck does not move it.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeckFile, DeckKind } from './native'

const KEY = 'hppt.shelf.v1'
const LIMIT = 200

export interface ShelfItem {
  path: string
  name: string
  kind: DeckKind
  addedAt: number
  openedAt: number | null
  /** Step shown when the last presentation ended. */
  lastStep?: number
  /** A password-protected package. */
  locked?: boolean
}

function load(): ShelfItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((x) => x && typeof x.path === 'string') : []
  } catch {
    return []
  }
}

export function lastUsed(item: ShelfItem): number {
  return item.openedAt ?? item.addedAt
}

export function useShelf() {
  const [items, setItems] = useState<ShelfItem[]>(load)
  // Mirror of the latest state, so callbacks can report what they changed.
  const ref = useRef(items)
  ref.current = items

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(items))
  }, [items])

  const commit = useCallback((next: ShelfItem[]) => {
    ref.current = next
    setItems(next)
  }, [])

  /** Adds decks; returns the ones that were already on the shelf. */
  const add = useCallback(
    (decks: DeckFile[]): ShelfItem[] => {
      const now = Date.now()
      const current = ref.current
      const byPath = new Map(current.map((i) => [i.path, i]))
      const duplicates: ShelfItem[] = []
      const fresh: ShelfItem[] = []
      for (const d of decks) {
        const existing = byPath.get(d.path)
        if (existing) duplicates.push(existing)
        else if (!fresh.some((f) => f.path === d.path))
          fresh.push({ path: d.path, name: d.name, kind: d.kind, addedAt: now, openedAt: null, locked: d.locked })
      }
      if (fresh.length) commit([...fresh, ...current].slice(0, LIMIT))
      return duplicates
    },
    [commit],
  )

  /** Removes a deck; returns a function that puts it back. */
  const remove = useCallback(
    (path: string): (() => void) => {
      const current = ref.current
      const index = current.findIndex((i) => i.path === path)
      if (index < 0) return () => {}
      const item = current[index]
      commit(current.filter((_, k) => k !== index))
      return () => {
        const now = ref.current
        if (now.some((i) => i.path === item.path)) return
        const next = [...now]
        next.splice(Math.min(index, next.length), 0, item)
        commit(next)
      }
    },
    [commit],
  )

  /** Records that a deck was presented, and where it ended. */
  const markOpened = useCallback(
    (path: string, lastStep: number) => {
      const now = Date.now()
      commit(ref.current.map((i) => (i.path === path ? { ...i, openedAt: now, lastStep } : i)))
    },
    [commit],
  )

  /** Puts the decks in the given order. Paths not listed keep their relative order at the end. */
  const reorder = useCallback(
    (paths: string[]) => {
      const current = ref.current
      const byPath = new Map(current.map((i) => [i.path, i]))
      const next = paths.flatMap((p) => byPath.get(p) ?? [])
      const listed = new Set(paths)
      commit([...next, ...current.filter((i) => !listed.has(i.path))])
    },
    [commit],
  )

  /** Records whether a deck turned out to be password protected. */
  const setLocked = useCallback(
    (path: string, locked: boolean) => {
      if (ref.current.find((i) => i.path === path)?.locked === locked) return
      commit(ref.current.map((i) => (i.path === path ? { ...i, locked } : i)))
    },
    [commit],
  )

  return { items, add, remove, markOpened, reorder, setLocked }
}
