// The audience window on the second screen: the deck on black, nothing else.
// Everything it shows comes from the presenter window; input here is forwarded there.
import { useEffect, useRef, useState } from 'react'
import { SlideSurface } from './SlideSurface'
import { DeckStage } from './DeckFrame'
import { onAudienceState, sendAudienceInput, sendAudienceReady, sendAudienceReport, type AudienceState } from './screens'

const REPORTED = ['audio-route', 'sound', 'mic', 'mic-request']

const IDLE_MS = 2000
const HELLO_MS = 400

export function Audience() {
  const [state, setState] = useState<AudienceState | null>(null)
  const [idle, setIdle] = useState(false)
  const idleTimer = useRef<number | undefined>(undefined)
  const wake = () => {
    setIdle(false)
    clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => setIdle(true), IDLE_MS)
  }

  useEffect(() => {
    document.documentElement.classList.add('audience-window')
    let heard = false
    const off = onAudienceState((s) => {
      heard = true
      setState(s)
    })
    // Say hello until the presenter answers: the listener above registers asynchronously.
    const hello = setInterval(() => (heard ? clearInterval(hello) : void sendAudienceReady()), HELLO_MS)
    void sendAudienceReady()
    window.addEventListener('resize', sendAudienceReady)
    return () => {
      window.removeEventListener('resize', sendAudienceReady)
      off()
      clearInterval(hello)
    }
  }, [])

  // The presenter handles every key exactly as if it had been pressed there.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || (e.repeat && e.key.toLowerCase() === 'r')) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && !['+', '=', '-', '_', '0'].includes(e.key)) return
      e.preventDefault()
      void sendAudienceInput({ key: mod && e.key === '0' ? 'zoomReset' : e.key })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    wake()
    return () => clearTimeout(idleTimer.current)
  }, [])

  const blank = state?.blank ?? 'none'
  const pan = state?.fixed && state.zoom.percent > 100 && blank === 'none' ? state.zoom.pan : undefined
  return (
    <div
      className={'audience' + (idle ? ' idle' : '')}
      onMouseMove={wake}
    >
      {state?.src && (
        <DeckStage
          stageKey={state.src}
          incoming={state.incoming && {
            key: state.incoming.src,
            src: state.incoming.src,
            canvas: state.incoming.fixed,
            onPrepared: () => void sendAudienceReport({ type: 'prepared', status: state.incoming?.src }),
          }}
          src={state.src}
          title={state.title}
          index={state.index}
          replay={state.replay}
          renderMode={state.smooth3D ? 'smooth' : undefined}
          canvas={state.fixed}
          zoom={state.zoom}
          videoOutput
          videoRetry={state.videoRetry}
          videoRequest={state.videoRequest}
          videoClicks={blank === 'none'}
          audio={state.audio}
          orbit={state.orbit}
          onMessage={(data) => {
            if (data.type === 'video' && data.index === state.index && state.src) {
              void sendAudienceReport({ type: 'video', src: state.src, index: state.index,
                status: typeof data.status === 'string' ? data.status.slice(0, 20) : undefined })
            }
            // Sound reports go to the presenter, which tells the user. Only plain strings are passed on.
            if (typeof data.type === 'string' && REPORTED.includes(data.type)) {
              void sendAudienceReport({
                type: data.type as 'audio-route',
                status: typeof data.status === 'string' ? data.status.slice(0, 40) : undefined,
              })
            }
          }}
        >
          <SlideSurface
            position={pan ? { ...pan, step: state.index } : state.orbit}
            panAspect={pan && state.fixed ? state.fixed.width / state.fixed.height : undefined}
            onDrag={(drag) => void sendAudienceInput({ key: pan ? 'pan' : 'orbit', drag })}
            next={() => void sendAudienceInput({ key: 'click' })}
            previous={() => void sendAudienceInput({ key: 'contextmenu' })}
          />
        </DeckStage>
      )}
      <div className={'show-blank ' + blank} />
    </div>
  )
}
