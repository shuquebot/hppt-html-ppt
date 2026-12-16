// Runs only in the opaque-origin preview. No host file paths, native APIs, or save commands.
;(() => {
  const key = 'data-hppt-field'
  const send = (type, el, extra = {}) =>
    parent.postMessage({ hppt: 1, type, field: Number(el.getAttribute(key)), ...extra }, '*')
  function target(node) {
    if (!(node instanceof Element)) return null
    return (
      node.closest('[' + key + ']') || (node.matches('video,audio') ? node.querySelector('source[' + key + ']') : null)
    )
  }
  function select(el) {
    document.querySelectorAll('[data-hppt-active]').forEach((e) => e.removeAttribute('data-hppt-active'))
    const box = el.tagName === 'SOURCE' ? el.parentElement : el
    box.setAttribute('data-hppt-active', '')
    const s = getSelection()
    let start = 0,
      end = 0
    if (s?.rangeCount && !s.isCollapsed && el.contains(s.anchorNode) && el.contains(s.focusNode)) {
      const r = s.getRangeAt(0)
      const before = document.createRange()
      before.selectNodeContents(el)
      before.setEnd(r.startContainer, r.startOffset)
      start = before.toString().length
      end = start + r.toString().length
    }
    send('edit-select', el, { start, end })
    measure(box, el)
  }
  function measure(box, el) {
    if (!box.matches('img,video') || !box.offsetWidth || !box.offsetHeight) return
    send('edit-box', el, {
      width: box.offsetWidth,
      height: box.offsetHeight,
      fit: getComputedStyle(box).objectFit,
      intrinsic: box.naturalWidth || box.videoWidth,
    })
  }
  function measureMedia() {
    for (const el of document.querySelectorAll(
      'img[data-hppt-field],video[data-hppt-field],video source[data-hppt-field]',
    )) {
      measure(el.tagName === 'SOURCE' ? el.parentElement : el, el)
    }
  }
  addEventListener('load', measureMedia)
  addEventListener('message', (e) => {
    if (e.source === parent && e.data?.type === 'goto') requestAnimationFrame(measureMedia)
  })
  addEventListener(
    'click',
    (e) => {
      e.stopImmediatePropagation()
      const el = target(e.target)
      if (!el || !el.matches('hppt-field') || el.closest('a')) e.preventDefault()
      if (el) select(el)
    },
    true,
  )
  addEventListener('pointerdown', (e) => e.stopImmediatePropagation(), true)
  addEventListener('pointerup', (e) => e.stopImmediatePropagation(), true)
  addEventListener(
    'focusin',
    (e) => {
      const el = target(e.target)
      if (el) select(el)
    },
    true,
  )
  document.addEventListener('selectionchange', () => {
    const el = target(document.activeElement)
    if (el && el.matches('hppt-field')) select(el)
  })
  addEventListener(
    'keydown',
    (e) => {
      e.stopImmediatePropagation()
      const el = target(e.target)
      if (e.isComposing) return
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        parent.postMessage({ hppt: 1, type: 'edit-history', forward: e.shiftKey || e.key.toLowerCase() === 'y' }, '*')
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        document.activeElement.blur()
        return
      }
      if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u', 's'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        if (e.key.toLowerCase() === 's') {
          if (e.isTrusted && !e.repeat) parent.postMessage({ hppt: 1, type: 'edit-focus-save', as: e.shiftKey }, '*')
        } else if (el) send('edit-format', el, { format: e.key.toLowerCase() })
      }
    },
    true,
  )
  for (const name of ['dragstart', 'dragover', 'drop', 'submit'])
    addEventListener(name, (e) => e.preventDefault(), true)
  addEventListener(
    'input',
    (e) => {
      const el = target(e.target)
      if (el?.matches('hppt-field') && !e.isComposing) send('edit-input', el, { value: el.innerText })
    },
    true,
  )
  addEventListener(
    'compositionend',
    (e) => {
      const el = target(e.target)
      if (el?.matches('hppt-field')) send('edit-input', el, { value: el.innerText })
    },
    true,
  )
})()
