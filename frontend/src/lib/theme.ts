export type Theme = 'light' | 'dark'

export function applyTheme(theme: Theme) {
  const root = document.documentElement
  root.dataset.theme = theme

  const pageColor = getComputedStyle(root).getPropertyValue('--page').trim()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', pageColor)
}
