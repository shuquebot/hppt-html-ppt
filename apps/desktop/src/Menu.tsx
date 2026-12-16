// A small context menu in the style of a native macOS menu: opens at the pointer,
// stays inside the window, and works with the keyboard.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export interface MenuItem {
  label: string
  icon?: ReactNode
  hint?: string
  destructive?: boolean
  disabled?: boolean
  run: () => void
}

export type MenuEntry = MenuItem | 'separator'

export function Menu({ x, y, items, onClose, label }: { x: number; y: number; items: MenuEntry[]; onClose: () => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [active, setActive] = useState(-1)
  const actionable = items.flatMap((item, i) => (item !== 'separator' && !item.disabled ? [i] : []))

  // Keep the menu inside the window, flipping it up or left near the edges.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const margin = 8
    setPos({
      left: x + width + margin > innerWidth ? Math.max(margin, x - width) : x,
      top: y + height + margin > innerHeight ? Math.max(margin, y - height) : y,
    })
    el.focus()
  }, [x, y])

  useEffect(() => {
    const close = (e: Event) => {
      if (e.type === 'mousedown' && ref.current?.contains(e.target as Node)) return
      onClose()
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('wheel', close, { passive: true })
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('wheel', close)
    }
  }, [onClose])

  const choose = (item: MenuItem) => {
    onClose()
    item.run()
  }

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ insetInlineStart: pos.left, insetBlockStart: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const at = actionable.indexOf(active)
        if (e.key === 'ArrowDown') setActive(actionable[(at + 1) % actionable.length])
        else if (e.key === 'ArrowUp') setActive(actionable[(at - 1 + actionable.length) % actionable.length])
        else if (e.key === 'Enter' && active >= 0) choose(items[active] as MenuItem)
        else if (e.key === 'Escape' || e.key === 'Tab') onClose()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {items.map((item, i) =>
        item === 'separator' ? (
          <div key={i} className="menu-separator" role="separator" />
        ) : (
          <button
            key={i}
            role="menuitem"
            className={'menu-item' + (item.destructive ? ' destructive' : '') + (active === i ? ' active' : '')}
            disabled={item.disabled}
            tabIndex={-1}
            onMouseEnter={() => setActive(i)}
            onMouseLeave={() => setActive(-1)}
            onClick={() => choose(item)}
          >
            <span className="menu-icon">{item.icon}</span>
            <span className="menu-label">{item.label}</span>
            {item.hint && <span className="menu-hint">{item.hint}</span>}
          </button>
        ),
      )}
    </div>
  )
}
