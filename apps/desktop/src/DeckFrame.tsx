// One running instance of a deck in a sandboxed frame, driven only through the HPPT bridge.
// The single-screen stage, the audience window and the presenter's previews each use one.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { SlideDrag } from './SlideSurface'
import { slidePlacement, type SlideZoom } from './slideZoom'
import type { Viewport } from './presentation'
import { serveMicrophone } from './microphone'
import { SILENT_COPY, type DeckAudio } from './audio'

/** Matches --radius-md. */
const RADIUS = 12

export function DeckFrame({
  src,
  srcdoc,
  title,
  index,
  replay = 0,
  renderMode,
  canvas,
  zoom,
  videoRetry,
  videoRequest = 0,
  videoClicks = false,
  videoOutput = false,
  audio = SILENT_COPY,
  orbit,
  preview = false,
  editing = false,
  staging = false,
  onPrepared,
  rounded = preview,
  onMessage,
  cover,
  children,
}: {
  src?: string
  srcdoc?: string
  title: string
  /** The step to show. Sent to the deck once it has reported in, and on every change. */
  index: number
  /** Monotonic request number. Resending audience state must not replay a step twice. */
  replay?: number
  /** Only the presenter mirror is rate-limited. Smooth mode limits pixel density. */
  renderMode?: 'monitor' | 'smooth'
  /**
   * The size the deck is laid out at, scaled uniformly to fit the box (letterboxed).
   * Null gives the deck the whole box, which is how a responsive deck fills the audience screen.
   * Previews pass the audience screen's size so a responsive deck keeps the same layout.
   */
  canvas: Viewport | null
  zoom?: SlideZoom
  /**
   * Sound settings for this copy (spec §7). Defaults to silent: only the copy the audience
   * hears is given real output and microphone settings. Previews are always silent.
   */
  audio?: DeckAudio
  /** Only active show frames opt in. Undefined keeps previews and editors out. */
  videoRetry?: boolean
  videoRequest?: number
  videoClicks?: boolean
  videoOutput?: boolean
  /** A silent copy for the presenter: no autoplay, no pointer input. */
  preview?: boolean
  editing?: boolean
  orbit?: SlideDrag
  staging?: boolean
  onPrepared?: () => void
  /** Rounded corners, as the presenter view shows its slides. */
  rounded?: boolean
  /** Every validated-shape bridge message from this frame (ready, viewport, blocked, error…). */
  onMessage?: (data: Record<string, unknown>) => void
  /** Drawn exactly over the deck's canvas (not the letterbox), such as a blank-screen veil. */
  cover?: ReactNode
  /** Drawn over the whole box. */
  children?: ReactNode
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [scale, setScale] = useState(0)
  const [loaded, setLoaded] = useState(false)
  // Bumped each time the deck reports in; a reloaded deck starts again at step 0.
  const [ready, setReady] = useState(0)
  const shown = useRef(0)
  const lastReplay = useRef(replay)
  // Set the role before the first script runs, even when promoting a preloaded frame.
  const role = editing ? undefined : preview ? 'preview' : renderMode
  const named = !src || src.startsWith('data:')
  const seq = useRef(0)
  const handler = useRef(onMessage)
  handler.current = onMessage
  const sound = preview ? SILENT_COPY : audio
  const soundKey = JSON.stringify(sound)
  // The staged copy is promoted in place even when activation grants the
  // microphone. A change between audience and silent presenter still reloads.
  const stagedCopy = useRef(staging)
  const micKey = stagedCopy.current && sound.mic !== 'silent' ? 'live' : sound.mic
  const stagingRef = useRef(staging)
  stagingRef.current = staging
  const soundRef = useRef(sound)
  soundRef.current = sound
  const video = useRef({ videoRetry, videoOutput })
  video.current = { videoRetry, videoOutput }
  const [blockedAt, setBlockedAt] = useState<number | null>(null)
  const direct = videoClicks && !preview && !staging && !editing && blockedAt === index
  const sentRequest = useRef(videoRequest)
  useEffect(() => {
    if (sentRequest.current === videoRequest) return
    sentRequest.current = videoRequest
    if (ready && !staging && !preview && !editing) {
      frameRef.current?.contentWindow?.postMessage({ hppt: 1, type: 'retry-video', index }, '*')
    }
  }, [videoRequest, ready, staging, preview, editing, index])
  const sendSound = () => {
    const { muted, volume, sinkId, sinkLabel, mic } = soundRef.current
    frameRef.current?.contentWindow?.postMessage({
      videoLive: video.current.videoRetry !== undefined && !preview && !stagingRef.current, ...video.current,
      hppt: 1, type: 'audio', preview, staging: stagingRef.current, muted, volume, sinkId, sinkLabel, mic,
    }, '*')
  }
  const allow = preview ? undefined : 'autoplay; speaker-selection'
  const stopMic = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => {
    stopMic.current?.()
    stopMic.current = null
  }, [src, srcdoc, sound.mic, sound.micId, sound.micLabel])

  useEffect(() => {
    setLoaded(false)
    setReady(0)
    shown.current = 0
  }, [src, srcdoc])

  // A script can request focus even through a click shield. Give the keys back to the
  // host, without activating an app or a window the user has switched away from.
  useEffect(() => {
    if (editing) return
    const recover = () => {
      const frame = frameRef.current
      if (frame && document.activeElement === frame && document.hasFocus()) {
        frame.blur()
        window.focus()
      }
    }
    const onBlur = () => queueMicrotask(recover)
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [editing])

  // Only messages from the frame this component created are listened to.
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.hppt !== 1) return
      if (data.type === 'mic-open') {
        const port = event.ports[0]
        if (!port) return
        stopMic.current?.()
        stopMic.current = serveMicrophone(port, soundRef.current)
        return
      }
      if (data.type === 'video' && data.index === shown.current) {
        setBlockedAt(data.status === 'blocked' ? shown.current : null)
      }
      if (data.type === 'audio-support') sendSound()
      if (data.type === 'ready') {
        shown.current = 0
        setReady((n) => n + 1)
      }
      handler.current?.(data)
    }
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [])

  // The bridge keeps the deck silent until it hears this; it asks with 'audio-support'.
  useEffect(() => {
    sendSound()
  }, [soundKey, staging, videoRetry, videoOutput])

  useEffect(() => {
    setLoaded(false)
    setReady(0)
    shown.current = 0
  }, [allow, micKey, role])

  useEffect(() => {
    if (!ready) return
    const repeat = lastReplay.current !== replay
    lastReplay.current = replay
    if (index === shown.current && !repeat) return
    const action = !repeat ? undefined : index === shown.current ? 'replay' : index === shown.current - 1 ? 'back' : undefined
    setBlockedAt(null)
    shown.current = index
    seq.current += 1
    frameRef.current?.contentWindow?.postMessage({ hppt: 1, type: 'goto', index, action, seq: seq.current }, '*')
  }, [ready, index, replay])

  useEffect(() => {
    if (!ready || !orbit) return
    frameRef.current?.contentWindow?.postMessage({ hppt: 1, type: 'orbit', ...orbit }, '*')
  }, [ready, orbit?.step, orbit?.x, orbit?.y])

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || !canvas) return
    const fit = () => setScale(Math.min(box.clientWidth / canvas.width, box.clientHeight / canvas.height))
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    return () => observer.disconnect()
  }, [canvas?.width, canvas?.height])

  // A ready bridge may precede fonts and images. Keep the current frame on screen
  // until the incoming document has also loaded and had a chance to paint.
  const prepared = useRef(onPrepared)
  prepared.current = onPrepared
  useEffect(() => {
    if (!staging || !loaded || !ready) return
    const paint = requestAnimationFrame(() => prepared.current?.())
    return () => cancelAnimationFrame(paint)
  }, [staging, loaded, ready])

  const visible = ready > 0 || loaded
  const place = slidePlacement(canvas, scale, rounded && canvas ? RADIUS : 0, zoom)
  return (
    <div className={staging ? 'deck-box staging' : direct ? 'deck-box video-click' : 'deck-box'} ref={boxRef} aria-hidden={staging || undefined}>
      {(src || srcdoc) && (
        <iframe
          key={`${src ?? ''}|${micKey}`}
          ref={frameRef}
          className={'deck-frame' + (preview ? ' preview' : '')}
          title={title}
          name={role && named ? `hppt-${role}` : undefined}
          src={role && !named ? `${src}?hppt-view=${role}` : src}
          srcDoc={srcdoc}
          sandbox="allow-scripts"
          allow={allow}
          referrerPolicy="no-referrer"
          inert={!editing && !direct}
          tabIndex={-1}
          aria-hidden={(preview && !editing) || undefined}
          onLoad={() => {
            setLoaded(true)
            sendSound()
          }}
          style={{
            ...place,
            transition: staging ? 'none' : undefined,
            opacity: visible && (!canvas || scale > 0) ? 1 : 0,
          }}
        />
      )}
      {cover && (
        <div className="deck-cover" style={place}>
          {cover}
        </div>
      )}
      {children}
    </div>
  )
}

// Preserve the actual iframe across the handoff. Both windows load their own muted
// copy in parallel, and the presenter commits only once both copies are ready.
export function DeckStage({ stageKey, incoming, ...live }: ComponentProps<typeof DeckFrame> & {
  stageKey: string
  incoming?: {
    key: string
    src?: string
    srcdoc?: string
    canvas: Viewport | null
    onMessage?: ComponentProps<typeof DeckFrame>['onMessage']
    onPrepared: () => void
  }
}) {
  return (
    <div className="stage-layers">
      {[
        <DeckFrame key={stageKey} {...live} />,
        incoming && (
          <DeckFrame key={incoming.key} src={incoming.src} srcdoc={incoming.srcdoc} canvas={incoming.canvas}
            title={live.title} index={0} replay={live.replay} staging rounded={live.rounded} renderMode={live.renderMode}
            audio={live.audio?.mic === 'silent' ? SILENT_COPY : { ...SILENT_COPY, mic: 'deny' }}
            onMessage={incoming.onMessage} onPrepared={incoming.onPrepared} />
        ),
      ]}
    </div>
  )
}
