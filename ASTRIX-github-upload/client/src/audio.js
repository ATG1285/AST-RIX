/**
 * Lightweight Web Audio soundtrack. No audio files are downloaded: the lobby
 * bed, answering pulse and correct-answer chime are synthesized on the device.
 * Browsers require a user gesture before audio can start, so call unlockAudio()
 * from the registration / answer buttons.
 */

let ctx = null
let master = null
let musicBus = null
let soundBus = null
let musicTimer = null
let musicMode = null
let musicStep = 0
let muted = false

function audioContext() {
  if (typeof window === 'undefined') return null
  const Constructor = window.AudioContext || window.webkitAudioContext
  if (!Constructor) return null
  if (!ctx) {
    ctx = new Constructor()
    master = ctx.createGain()
    master.gain.value = muted ? 0 : 0.9
    master.connect(ctx.destination)
    musicBus = ctx.createGain()
    musicBus.gain.value = 0.5
    musicBus.connect(master)
    soundBus = ctx.createGain()
    soundBus.gain.value = 1
    soundBus.connect(master)
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

export function unlockAudio() {
  return Boolean(audioContext())
}

export function setMuted(value) {
  muted = Boolean(value)
  if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : 0.9, ctx.currentTime, 0.04)
  return muted
}

export function toggleMuted() {
  return setMuted(!muted)
}

export function isMuted() {
  return muted
}

function tone(frequency, start, duration, type, volume, destination) {
  if (!ctx) return
  const oscillator = ctx.createOscillator()
  const envelope = ctx.createGain()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(frequency, start)
  envelope.gain.setValueAtTime(0.0001, start)
  envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), start + 0.025)
  envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  oscillator.connect(envelope)
  envelope.connect(destination || musicBus)
  oscillator.start(start)
  oscillator.stop(start + duration + 0.05)
}

function scheduleNote() {
  if (!ctx || !musicMode) return
  const now = ctx.currentTime + 0.04
  const question = musicMode === 'question'
  const pattern = question ? [220, 220, 277.18, 329.63] : [261.63, 329.63, 392, 493.88]
  const note = pattern[musicStep % pattern.length]
  tone(note, now, question ? 0.3 : 0.55, question ? 'triangle' : 'sine', question ? 0.055 : 0.04)
  if (question && musicStep % 2 === 0) tone(110, now, 0.18, 'sine', 0.05)
  musicStep += 1
}

/** Starts (or switches) the background bed. Safe to call every state update. */
export function startMusic(mode = 'lobby') {
  const nextMode = mode === 'question' ? 'question' : 'lobby'
  if (!audioContext()) return false
  if (musicMode === nextMode && musicTimer) return true
  stopMusic()
  musicMode = nextMode
  musicStep = 0
  scheduleNote()
  musicTimer = setInterval(scheduleNote, nextMode === 'question' ? 420 : 620)
  return true
}

export function stopMusic() {
  if (musicTimer) clearInterval(musicTimer)
  musicTimer = null
  musicMode = null
}

/** A short ascending chime played only when the player's answer was correct. */
export function playCorrect() {
  if (!audioContext()) return false
  const start = ctx.currentTime + 0.02
  ;[523.25, 659.25, 783.99, 1046.5].forEach((frequency, index) => {
    tone(frequency, start + index * 0.09, 0.42, 'sine', 0.16, soundBus)
  })
  return true
}

export function disposeAudio() {
  stopMusic()
  if (ctx) {
    ctx.close().catch(() => {})
    ctx = null
    master = null
    musicBus = null
    soundBus = null
  }
}
