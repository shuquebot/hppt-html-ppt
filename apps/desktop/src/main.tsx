import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@hppt/ui/tokens.css'
import '@hppt/ui/base.css'
import './app.css'
import { PrefsProvider } from './prefs'
import { App } from './App'
import { Audience } from './Audience'
import { isAudienceWindow } from './screens'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* The second-screen window shows only the deck, driven by the presenter window. */}
    {isAudienceWindow() ? (
      <Audience />
    ) : (
      <PrefsProvider>
        <App />
      </PrefsProvider>
    )}
  </StrictMode>,
)
