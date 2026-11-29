import { useCallback, useEffect, useRef, useState } from 'react'
import { createSocket } from '../api.js'

/**
 * Maintains one Socket.IO connection for a quiz and re-subscribes after every
 * reconnect so a refreshed or dropped client immediately receives authoritative
 * server state.
 */
export function useQuizSocket({ quizId, role, token, ownerKey, onState }) {
  const [connected, setConnected] = useState(false)
  const [error, setError] = useState('')
  const socketRef = useRef(null)
  const onStateRef = useRef(onState)
  onStateRef.current = onState

  useEffect(() => {
    if (!quizId) return undefined
    const socket = createSocket()
    socketRef.current = socket

    const subscribe = () => {
      socket.emit('subscribe', { quizId: Number(quizId), role, token, ownerKey })
    }

    socket.on('connect', () => {
      setConnected(true)
      subscribe()
    })
    socket.on('disconnect', () => setConnected(false))
    socket.on('connect_error', () => setConnected(false))
    socket.on('state', (state) => {
      if (state?.error) setError(state.error)
      else setError('')
      // Forward error states too so the page can show the session-issue screen
      // (for example when the organizer kicks a participant).
      onStateRef.current?.(state)
    })
    socket.on('action:error', (payload) => setError(payload?.message || 'Action failed.'))

    return () => {
      socket.removeAllListeners()
      socket.disconnect()
      socketRef.current = null
    }
  }, [quizId, role, token, ownerKey])

  const send = useCallback((event, payload = {}) => {
    return new Promise((resolve) => {
      const socket = socketRef.current
      if (!socket?.connected) {
        resolve({ ok: false, error: 'Reconnecting to the server…' })
        return
      }
      socket.emit(event, payload, (response) => resolve(response || { ok: false, error: 'No response from server.' }))
    })
  }, [])

  return { connected, error, setError, send }
}
