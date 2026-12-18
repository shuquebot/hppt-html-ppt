// Shelf thumbnails. Made natively (the package's cover, else a picture of the first step),
// requested lazily for cards on screen, one at a time so the shelf never waits on them.
import { useEffect, useRef, useState, type RefObject } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { inTauri } from './native'

/** Results of this session: a data URL, or null for "keep the placeholder". */
const results = new Map<string, string | null>()
const listeners = new Set<() => void>()
let generation = 0

interface Job {
  key: string
  path: string
  password?: string
  /** Whether the card still wants it when its turn comes. */
  wanted: () => boolean
  /** Called when the job is dropped because the card left the screen. */
  skip: () => void
  done: (url: string | null) => void
}
const queue: Job[] = []
let running = false

function keyOf(path: string, password?: string): string {
  // A locked deck has no thumbnail until its password is known.
  return password ? `${path}\u0000unlocked` : path
}

async function pump() {
  if (running) return
  running = true
  while (queue.length) {
    const job = queue.shift()!
    if (!job.wanted()) {
      job.skip()
      continue
    }
    let url: string | null = null
    try {
      url = await invoke<string | null>('deck_thumbnail', { path: job.path, password: job.password ?? null })
    } catch {
      url = null
    }
    // A failed refresh keeps the picture made earlier this session.
    if (url || !results.get(job.key)) results.set(job.key, url)
    job.done(url)
  }
  running = false
}

// Coming back to the app may follow an edit to a deck: ask again (cheap when nothing changed).
if (inTauri) {
  window.addEventListener('focus', () => {
    generation += 1
    listeners.forEach((fn) => fn())
  })
}

/**
 * The thumbnail of a deck, or null while there is none. Requested only once the card
 * (`ref`) is on screen. `locked` decks are asked for only when their password is known.
 */
export function useThumbnail(ref: RefObject<Element | null>, path: string, locked: boolean, password?: string): string | null {
  const key = keyOf(path, password)
  const [url, setUrl] = useState<string | null>(() => results.get(key) ?? null)
  const [gen, setGen] = useState(generation)

  useEffect(() => {
    const bump = () => setGen(generation)
    listeners.add(bump)
    return () => void listeners.delete(bump)
  }, [])

  useEffect(() => {
    if (results.has(key)) setUrl(results.get(key) ?? null)
    if (!inTauri || (locked && !password)) return
    const el = ref.current
    if (!el) return
    let visible = false
    let queued = false
    let alive = true
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting)
        if (!visible || queued) return
        queued = true
        queue.push({
          key,
          path,
          password,
          wanted: () => alive && visible,
          skip: () => {
            queued = false
          },
          done: (next) => {
            queued = false
            // Keep what is shown until something better arrives.
            if (alive && next) setUrl(next)
          },
        })
        void pump()
      },
      { rootMargin: '200px' },
    )
    observer.observe(el)
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [key, path, password, locked, gen, ref])

  return url
}

/** Keep only a small working set. Recheck visibility between captures after a long jump. */
export function useStepPreviews(root: RefObject<HTMLOListElement | null>, id: string | null, count: number, current: number) {
  // A native capture spins up a separate webview. Leave the first part of a
  // transition free, and skip steps that scroll past during rapid navigation.
  const focus = useRef(current)
  const resumeAt = useRef(0)
  useEffect(() => {
    focus.current = current
    resumeAt.current = performance.now() + 700
  }, [current])
  const [visible, setVisible] = useState(new Set<number>())
  const [pictures, setPictures] = useState(new Map<number, string | null>())
  useEffect(() => {
    const list = root.current
    if (!list) return
    let alive = true
    let running = false
    const wanted = new Set<number>()
    const cache = new Map<number, string | null>()
    const capture = async () => {
      if (!id || running) return
      running = true
      while (alive) {
        const distance = (i: number) => Math.abs(i - focus.current)
        const index = [...wanted].filter((i) => !cache.has(i)).sort((a, b) => distance(a) - distance(b) || b - a)[0]
        if (index === undefined) break
        const wait = resumeAt.current - performance.now()
        if (wait > 0) {
          await new Promise((resolve) => setTimeout(resolve, wait))
          continue
        }
        const url = await invoke<string | null>('step_thumbnail', { id, index }).catch(() => null)
        if (!alive) break
        if (!wanted.has(index)) continue
        cache.set(index, url)
        for (const old of cache.keys()) {
          if (cache.size <= 20) break
          if (!wanted.has(old)) cache.delete(old)
        }
        setPictures(new Map(cache))
      }
      running = false
    }
    // Warm a couple of images beyond the strip. Never pre-mount extra live frames.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.step)
        if (entry.isIntersecting) wanted.add(index)
        else wanted.delete(index)
      }
      // Browser previews have no snapshot API. Only mount visible sandboxed frames there.
      if (!id) setVisible(new Set(wanted))
      else void capture()
    }, { root: list, rootMargin: id ? '0px 240px 0px 120px' : '0px' })
    for (const item of list.children) observer.observe(item)
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [root, id, count])
  return { visible, pictures }
}
