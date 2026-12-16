// The audience window on the second screen: the deck on black, nothing else.
// Everything it shows comes from the presenter window; input here is forwarded there.
import { useEffect, useState } from 'react'
import { OrbitSurface } from './samples/OrbitSurface'
import { DeckStage } from './DeckFrame'
import { onAudienceState, sendAudienceInput, sendAudienceReady, sendAudienceReport, type AudienceState } from './screens'

const REPORTED = ['audio-route', 'sound', 'mic', 'mic-request']

const IDLE_MS = 2000
const HELLO_MS = 400

export function Audience() {
  const [state, setState] = useState<AudienceState | null>(null)
  const [idle, setIdle] = useState(false)
  const [activity, setActivity] = useState(0)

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
    return () => {
      off()
      clearInterval(hello)
    }
  }, [])

  // The presenter handles every key exactly as if it had been pressed there.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      e.preventDefault()
      void sendAudienceInput({ key: e.key })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => setIdle(true), IDLE_MS)
    return () => clearTimeout(timer)
  }, [activity])

  const blank = state?.blank ?? 'none'
  return (
    <div
      className={'audience' + (idle ? ' idle' : '')}
      onMouseMove={() => {
        setIdle(false)
        setActivity((n) => n + 1)
      }}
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
          canvas={state.fixed}
          audio={state.audio}
          orbit={state.orbit}
          onMessage={(data) => {
            // Sound reports go to the presenter, which tells the user. Only plain strings are passed on.
            if (typeof data.type === 'string' && REPORTED.includes(data.type)) {
              void sendAudienceReport({
                type: data.type as 'audio-route',
                status: typeof data.status === 'string' ? data.status.slice(0, 40) : undefined,
              })
            }
          }}
        >
          <OrbitSurface position={state.orbit}
            onDrag={(drag) => void sendAudienceInput({ key: 'orbit', drag })}
            next={() => void sendAudienceInput({ key: 'click' })}
            previous={() => void sendAudienceInput({ key: 'contextmenu' })}
          />
        </DeckStage>
      )}
      <div className={'show-blank ' + blank} />
    </div>
  )
}
