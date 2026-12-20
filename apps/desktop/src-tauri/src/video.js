// Private WKContentWorld. The deck cannot call this function, override play(),
// or send native messages. Keep the original media element and its audio route.
;(() => {
  if (window === parent || location.protocol !== 'hpptdeck:') return
  const role = new URLSearchParams(location.search).get('hppt-view')
  if (role === 'preview' || role === 'thumbnail') return
  const pending = new Set()
  let live = false
  addEventListener('message', (event) => {
    if (event.source !== parent || event.data?.hppt !== 1) return
    if (event.data.type === 'audio') {
      live = !!event.data.videoLive && !event.data.preview && !event.data.staging
      if (!live) pending.clear()
    }
    if (event.data.type === 'goto') pending.clear()
  })
  addEventListener('hppt-video-cancel', (event) => pending.delete(event.composedPath()[0]), true)
  addEventListener('hppt-video-request', (event) => {
    const video = event.composedPath()[0]
    if (!live || !(video instanceof HTMLVideoElement) || !video.isConnected || !video.paused) return
    event.preventDefault() // acknowledged synchronously, even if a request is already scheduled
    const schedule = !pending.size
    pending.add(video)
    if (schedule) window.webkit.messageHandlers.resumeVideo.postMessage(null)
  }, true)
  globalThis.hpptResumeVideo = () => {
    const videos = Array.from(pending)
    pending.clear()
    for (const video of videos) {
      if (!live || !video.isConnected || !video.paused) continue
      video.play().catch(() => video.dispatchEvent(new Event('hppt-video-failed')))
    }
  }
})()
