// Self-contained playback code for exported decks. Media URLs may be inline or package-relative.
;(() => {
  const script = document.currentScript
  const settings = JSON.parse(script.previousElementSibling.textContent)
  const selector = '.hppt-slide,.slide,[data-slide],.page,section[data-page],.slides > section'
  const first = document.querySelector(selector)
  const pages = first
    ? Array.from(first.parentElement.children).filter((el) => el.matches(selector))
    : [document.querySelector('main') || document.body]
  const common = settings[0] || {}
  const sound = new Audio()
  sound.loop = true
  let track, playing, current
  const videos = new Map()
  const play = (el) => {
    if (el?.paused) el.play().catch(() => {})
  }
  function activate(page) {
    const video = videos.get(page)
    if (playing !== video) {
      playing?.pause()
      playing = video
    }
    play(playing)
    const music = settings[page]?.music ?? common.music
    if (track !== music?.src) {
      sound.pause()
      track = music?.src
      if (track) sound.src = track
    }
    if (track) {
      sound.volume = music.volume / 100
      play(sound)
    }
    current = page
  }
  pages.forEach((el, i) => {
    const bg = settings[i + 1]?.fill ?? common.fill
    if (!bg) return
    const css =
      bg.kind === 'solid'
        ? bg.from
        : bg.kind === 'gradient'
          ? 'linear-gradient(' + bg.angle + 'deg,' + bg.from + ',' + bg.to + ')'
          : bg.kind === 'image'
            ? 'center / cover no-repeat url("' + bg.src + '")'
            : '#000'
    el.style.setProperty('background', css, 'important')
    if (bg.kind !== 'video') return
    // Keep the original element's position, layout and event targets. Isolate
    // the video from the deck's CSS and media selectors inside a shadow root.
    el.style.setProperty('isolation', 'isolate', 'important')
    const layer = document.createElement('hppt-backdrop')
    const position = getComputedStyle(el).position === 'static' ? 'fixed' : 'absolute'
    layer.style.cssText =
      'position:' +
      position +
      '!important;inset:0!important;z-index:-1!important;pointer-events:none!important;overflow:hidden!important'
    layer.setAttribute('aria-hidden', 'true')
    const video = document.createElement('video')
    video.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block'
    video.muted = true
    video.playsInline = true
    video.loop = true
    video.preload = 'none'
    video.src = bg.src
    layer.attachShadow({ mode: 'open' }).append(video)
    el.append(layer)
    videos.set(i + 1, video)
  })
  function detect() {
    const found = pages.findIndex((el) => {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return (
        !el.hidden &&
        el.getAttribute('aria-hidden') !== 'true' &&
        s.visibility !== 'hidden' &&
        s.opacity !== '0' &&
        r.width > 0 &&
        r.height > 0 &&
        r.right > 0 &&
        r.bottom > 0 &&
        r.left < innerWidth &&
        r.top < innerHeight
      )
    })
    if (found >= 0) activate(found + 1)
  }
  let timer
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(detect, 60)
  }
  const observer = new MutationObserver(schedule)
  for (const el of pages)
    observer.observe(el, { attributes: true, attributeFilter: ['class', 'hidden', 'style', 'aria-hidden'] })
  addEventListener('transitionend', schedule)
  addEventListener('scroll', schedule, true)
  addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.hppt !== 1) return
    if (e.data.type === 'goto') {
      const page = window.hppt?.steps?.[e.data.index]?.page
      if (page && pages[page - 1]) activate(page)
      else schedule()
    }
    if (e.data.type === 'audio' && !e.data.preview && !e.data.staging) activate(current || 1)
  })
  for (const name of ['pointerdown', 'keydown']) addEventListener(name, () => activate(current || 1), true)
  detect()
})()
