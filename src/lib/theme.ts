export type ThemePref = 'auto' | 'light' | 'dark'
const KEY = 'cockpit.theme'

export const getThemePref = (): ThemePref => (localStorage.getItem(KEY) as ThemePref) || 'light'

let mq: MediaQueryList | undefined
const onChange = () => applyTheme(getThemePref())

/** Applique le thème (avant le premier rendu dans main.tsx, pour éviter un flash). Clair par défaut. */
export function applyTheme(pref: ThemePref = getThemePref()): void {
  mq ??= window.matchMedia('(prefers-color-scheme: dark)')
  mq.removeEventListener?.('change', onChange)
  const dark = pref === 'dark' || (pref === 'auto' && mq.matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (pref === 'auto') mq.addEventListener?.('change', onChange)
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#0b0b0f' : '#f2f2f7'))
}

export function setThemePref(pref: ThemePref): void {
  localStorage.setItem(KEY, pref)
  applyTheme(pref)
}
