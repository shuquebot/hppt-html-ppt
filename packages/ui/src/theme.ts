// Appearance preference: follows the system unless the user picks light or dark.
export type Appearance = 'system' | 'light' | 'dark'

export function applyAppearance(appearance: Appearance, root: HTMLElement = document.documentElement): void {
  if (appearance === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', appearance)
}

/** The theme actually shown, taking the system preference into account. */
export function effectiveTheme(appearance: Appearance): 'light' | 'dark' {
  if (appearance !== 'system') return appearance
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
