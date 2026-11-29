import crypto from 'node:crypto'

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex')
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function makeAccessCode(length = 6) {
  let out = ''
  for (let i = 0; i < length; i += 1) {
    out += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)]
  }
  return out
}

export function normalizeName(name) {
  return String(name ?? '').trim().toLocaleLowerCase('en-US')
}

export function formatParticipantId(n) {
  return `AST-${String(n).padStart(4, '0')}`
}

export function nowMs() {
  return Date.now()
}

export function asBool(value, fallback = false) {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase())
  return fallback
}

export function safeJsonParse(text, fallback = null) {
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

export function clampInt(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}
