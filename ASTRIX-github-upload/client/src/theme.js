export const THEME_PRESETS = [
  { name: 'Violet', primary: '#7c5cff', secondary: '#38bdf8', background: '#0c1026' },
  { name: 'Green', primary: '#22c55e', secondary: '#86efac', background: '#062018' },
  { name: 'Ocean', primary: '#0ea5e9', secondary: '#67e8f9', background: '#061626' },
  { name: 'Sunset', primary: '#f97316', secondary: '#facc15', background: '#241006' },
  { name: 'Rose', primary: '#f43f5e', secondary: '#fb923c', background: '#240710' },
  { name: 'Gold', primary: '#eab308', secondary: '#fde68a', background: '#1f1a05' },
]

export const FONT_PRESETS = [
  { name: 'Modern', value: "'Plus Jakarta Sans', system-ui, sans-serif" },
  { name: 'Classic', value: "Georgia, 'Times New Roman', serif" },
  { name: 'Mono', value: "ui-monospace, SFMono-Regular, Consolas, monospace" },
  { name: 'Rounded', value: "'Trebuchet MS', 'Segoe UI', system-ui, sans-serif" },
]

export const DEFAULT_THEME = THEME_PRESETS[0]

export function normalizeTheme(theme = {}) {
  const validHex = (value, fallback) => (/^#[0-9a-f]{6}$/i.test(String(value ?? '')) ? String(value) : fallback)
  const font = FONT_PRESETS.some((item) => item.name === theme.font) ? theme.font : 'Modern'
  return {
    primary: validHex(theme.primary, DEFAULT_THEME.primary),
    secondary: validHex(theme.secondary, DEFAULT_THEME.secondary),
    background: validHex(theme.background, DEFAULT_THEME.background),
    font,
  }
}

export function hexToRgb(hex) {
  const value = String(hex || '').replace('#', '')
  if (!/^[0-9a-f]{6}$/i.test(value)) return { r: 124, g: 92, b: 255 }
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  }
}

export function rgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex)
  return `rgba(${r},${g},${b},${alpha})`
}

export function mix(hexA, hexB, amount = 0.5) {
  const a = hexToRgb(hexA)
  const b = hexToRgb(hexB)
  const channel = (x, y) => Math.round(x + (y - x) * amount).toString(16).padStart(2, '0')
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`
}

export function fontStack(name) {
  return (FONT_PRESETS.find((item) => item.name === name) || FONT_PRESETS[0]).value
}

function setVars(theme) {
  const safe = normalizeTheme(theme)
  const root = document.documentElement
  const darkerBackground = mix(safe.background, '#000000', 0.45)
  const lightPrimary = mix(safe.primary, '#ffffff', 0.62)
  const vars = {
    '--accent': safe.primary,
    '--accent-dark': mix(safe.primary, '#000000', 0.18),
    '--accent-soft': rgba(safe.primary, 0.16),
    '--player-primary': safe.primary,
    '--player-secondary': safe.secondary,
    '--player-background': safe.background,
    '--player-background-dark': darkerBackground,
    '--player-glow': rgba(safe.primary, 0.22),
    '--player-glow-soft': rgba(safe.secondary, 0.12),
    '--player-soft': rgba(safe.primary, 0.32),
    '--player-border': rgba(safe.primary, 0.48),
    '--player-text': lightPrimary,
    '--player-font': fontStack(safe.font),
  }
  for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value)
  root.dataset.playerTheme = safe.font
  return safe
}

/** Applies a quiz's theme to the Player App. */
export function applyPlayerTheme(theme) {
  return setVars(theme)
}

/** Applies a quiz's theme to the Creator App while its host panel is open. */
export function applyCreatorTheme(theme) {
  const previous = {
    accent: document.documentElement.style.getPropertyValue('--accent'),
    dark: document.documentElement.style.getPropertyValue('--accent-dark'),
    soft: document.documentElement.style.getPropertyValue('--accent-soft'),
  }
  setVars(theme)
  return () => {
    const root = document.documentElement
    if (previous.accent) root.style.setProperty('--accent', previous.accent)
    else root.style.removeProperty('--accent')
    if (previous.dark) root.style.setProperty('--accent-dark', previous.dark)
    else root.style.removeProperty('--accent-dark')
    if (previous.soft) root.style.setProperty('--accent-soft', previous.soft)
    else root.style.removeProperty('--accent-soft')
  }
}
