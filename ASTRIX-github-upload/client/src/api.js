import { io } from 'socket.io-client'

const OWNER_STORAGE_KEY = 'ast-rix:owners'

function ownerMap() {
  try {
    return JSON.parse(localStorage.getItem(OWNER_STORAGE_KEY) || '{}')
  } catch {
    return {}
  }
}

export function getOwnerKey(quizId) {
  return ownerMap()[String(quizId)] || ''
}

export function rememberOwner(quizId, key) {
  const map = ownerMap()
  map[String(quizId)] = key
  localStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(map))
}

export function forgetOwner(quizId) {
  const map = ownerMap()
  delete map[String(quizId)]
  localStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(map))
}

export function participantTokenKey(quizId) {
  return `ast-rix:participant:${quizId}`
}

let shareOrigin = window.__AST_RIX_SHARE_ORIGIN__ || ''

export async function initShareOrigin() {
  if (shareOrigin) return shareOrigin
  try {
    const config = await api('/config')
    shareOrigin = config.publicOrigin || ''
  } catch {
    /* fall back to the current origin */
  }
  return shareOrigin
}

export function getShareOrigin() {
  return shareOrigin || window.location.origin
}

export function openExternal(url) {
  if (window.electronAPI?.openExternal) window.electronAPI.openExternal(url)
  else window.open(url, '_blank')
}

export async function api(path, { method = 'GET', body, ownerId, headers = {}, ...rest } = {}) {
  const finalHeaders = { 'Content-Type': 'application/json', ...headers }
  if (ownerId) {
    const key = getOwnerKey(ownerId)
    if (key) finalHeaders['x-owner-key'] = key
  }
  const response = await fetch(`/api${path}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    ...rest,
  })
  let data = null
  try {
    data = await response.json()
  } catch {
    /* empty response */
  }
  if (!response.ok) {
    throw new Error(data?.error || `Request failed (${response.status})`)
  }
  return data
}

export function createSocket() {
  return io({
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 400,
    reconnectionDelayMax: 2000,
  })
}
