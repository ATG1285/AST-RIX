import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Router } from 'express'
import { db, getSettings, setSettings } from '../db.js'
import { generateQuizWithAI } from '../ai.js'
import {
  createQuiz,
  createSampleQuiz,
  deleteQuiz,
  duplicateQuiz,
  getQuizByCode,
  getQuizRow,
  listQuizzes,
  registerParticipant,
  serializeQuiz,
  updateQuiz,
} from '../models.js'
import {
  addAIPlayers,
  advanceQuestion,
  buildHostState,
  emitState,
  endQuiz,
  getFinalResult,
  kickParticipant,
  pauseQuiz,
  removeAIPlayer,
  removeAIPlayers,
  recordViolation,
  revealAnswer,
  revealPlayer,
  resumeQuiz,
  setRegistration,
  startQuiz,
  submitAnswer,
} from '../engine.js'


export const api = Router()

function fail(res, error) {
  const status = error.status || (String(error.code || '').startsWith('SQLITE_CONSTRAINT') ? 409 : 400)
  res.status(status).json({ error: error.message || 'Something went wrong.' })
}

function asyncRoute(handler) {
  return (req, res) => {
    try {
      const result = handler(req, res)
      if (result && typeof result.then === 'function') result.catch((error) => fail(res, error))
    } catch (error) {
      fail(res, error)
    }
  }
}

function ownerKeyOf(req) {
  return req.get('x-owner-key') || req.body?.ownerKey || req.query?.ownerKey
}

/* ---------------------------------- meta --------------------------------- */

api.get('/health', (_req, res) => res.json({ ok: true, service: 'AST RIX', time: Date.now() }))

const serverDir = path.dirname(fileURLToPath(import.meta.url))

// The share script writes the current tunnel URL here. Read it fresh on each
// request so a tunnel started after the app launched is picked up immediately.
function detectedShareUrl() {
  const file = process.env.AST_RIX_DB_PATH
    ? path.join(path.dirname(process.env.AST_RIX_DB_PATH), 'share-url.txt')
    : path.join(serverDir, '..', '..', 'share-url.txt')
  try {
    const url = fs.readFileSync(file, 'utf8').trim()
    return /^https?:\/\//i.test(url) ? url : ''
  } catch {
    return ''
  }
}

// The desktop app sets PUBLIC_ORIGIN to a LAN-reachable address so that copied
// player/host links are shareable even though the app loads on 127.0.0.1.
api.get('/config', (_req, res) => res.json({
  publicOrigin: process.env.PUBLIC_ORIGIN || '',
  shareUrl: detectedShareUrl(),
}))

api.get('/settings', (_req, res) => res.json(getSettings()))

api.put('/settings', asyncRoute((req, res) => {
  const allowed = [
    'default_base_points',
    'default_question_duration',
    'default_result_display',
    'default_question_count',
    'default_bonus_multiplier',
    'auto_progression',
    'timer_enabled',
    'accent_color',
    'organizer_name',
    'sound_enabled',
    'music_enabled',
  ]
  const values = {}
  for (const key of allowed) {
    if (req.body?.[key] !== undefined) values[key] = req.body[key]
  }
  setSettings(values)
  return res.json(getSettings())
}))

/* ---------------------------------- AI ------------------------------------ */

// The API key is passed per request from the Creator browser and is never stored.
api.post('/ai/generate', asyncRoute(async (req, res) => {
  const settings = getSettings()
  const draft = await generateQuizWithAI({
    topic: req.body?.topic,
    mode: req.body?.mode,
    roundCount: req.body?.roundCount,
    questionsPerRound: req.body?.questionsPerRound,
    questionCount: req.body?.questionCount,
    difficulty: req.body?.difficulty,
    apiKey: req.body?.apiKey,
    model: req.body?.model,
    baseUrl: req.body?.baseUrl,
    basePoints: settings.default_base_points,
    bonusMultiplier: settings.default_bonus_multiplier,
  })
  return res.json(draft)
}))

/* -------------------------------- dashboard ------------------------------- */

api.get('/dashboard', (_req, res) => {
  const counts = {
    totalQuizzes: db.prepare('SELECT COUNT(*) AS count FROM quizzes').get().count,
    activeQuizzes: db.prepare("SELECT COUNT(*) AS count FROM quizzes WHERE status IN ('active','paused')").get().count,
    completedQuizzes: db.prepare("SELECT COUNT(*) AS count FROM quizzes WHERE status = 'completed'").get().count,
    totalParticipants: db.prepare('SELECT COUNT(*) AS count FROM participants').get().count,
    draftQuizzes: db.prepare("SELECT COUNT(*) AS count FROM quizzes WHERE status = 'draft'").get().count,
  }
  const recentActivity = db
    .prepare('SELECT * FROM quizzes ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 8')
    .all()
    .map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      accessCode: row.access_code,
      participantCount: db.prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ?').get(row.id).count,
      timestamp: row.updated_at || row.created_at,
    }))

  const recentResults = db
    .prepare("SELECT * FROM quizzes WHERE status = 'completed' ORDER BY ended_at DESC LIMIT 5")
    .all()
    .map((row) => {
      const winner = db
        .prepare('SELECT name, participant_id, total_score FROM participants WHERE quiz_id = ? ORDER BY final_rank ASC LIMIT 1')
        .get(row.id)
      return {
        quizId: row.id,
        title: row.title,
        endedAt: row.ended_at,
        winner: winner
          ? { name: winner.name, participantId: winner.participant_id, score: winner.total_score }
          : null,
      }
    })

  res.json({ counts, recentActivity, recentResults })
})

/* --------------------------------- quizzes -------------------------------- */

api.get('/quizzes', (_req, res) => res.json(listQuizzes()))

api.post('/quizzes/sample', asyncRoute((req, res) => {
  const defaultBasePoints = Number(req.body?.defaultBasePoints) || 100
  const quiz = createSampleQuiz(defaultBasePoints)
  return res.status(201).json(quiz)
}))

api.post('/quizzes', asyncRoute((req, res) => {
  const quiz = createQuiz(req.body, { publish: req.body?.publish === true })
  return res.status(201).json(quiz)
}))

api.get('/quizzes/by-code/:code', asyncRoute((req, res) => {
  const quiz = getQuizByCode(req.params.code)
  if (!quiz) throw Object.assign(new Error('No quiz found with that code.'), { status: 404 })
  const full = serializeQuiz(quiz)
  return res.json({
    id: full.id,
    title: full.title,
    description: full.description,
    category: full.category,
    coverImage: full.coverImage,
    instructions: full.instructions,
    questionCount: full.questionCount,
    configuredQuestionCount: full.configuredQuestionCount,
    mode: full.mode,
    roundCount: full.roundCount,
    questionsPerRound: full.questionsPerRound,
    requiredQuestionCount: full.requiredQuestionCount,
    antiCheatEnabled: full.antiCheatEnabled,
    currentRound: full.currentRound,
    bonusQuestions: full.bonusQuestions,
    theme: full.theme,
    audio: full.audio,
    settings: full.settings,
    participantCount: full.participantCount,
    registrationOpen: full.registrationOpen,
    status: full.status,
  })
}))

api.get('/quizzes/:id', asyncRoute((req, res) => {
  const row = getQuizRow(Number(req.params.id))
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKeyOf(req) !== row.owner_key) throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  return res.json(serializeQuiz(row, { includeQuestions: true }))
}))

api.put('/quizzes/:id', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const row = getQuizRow(id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKeyOf(req) !== row.owner_key) throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  const updated = updateQuiz(id, req.body, { publish: req.body?.publish === true })
  emitState(id)
  return res.json(updated)
}))

api.delete('/quizzes/:id', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const row = getQuizRow(id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKeyOf(req) !== row.owner_key) throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  return res.json(deleteQuiz(id))
}))

api.post('/quizzes/:id/duplicate', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const row = getQuizRow(id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKeyOf(req) !== row.owner_key) throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  return res.status(201).json(duplicateQuiz(id))
}))

api.post('/quizzes/:id/publish', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const row = getQuizRow(id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKeyOf(req) !== row.owner_key) throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  const full = serializeQuiz(row, { includeQuestions: true })
  const updated = updateQuiz(id, full, { publish: true })
  return res.json(updated)
}))

/* ----------------------------- participant signup -------------------------- */

api.post('/participants/register', asyncRoute((req, res) => {
  const code = String(req.body?.code ?? '').trim().toUpperCase()
  const result = registerParticipant(code, req.body?.name)
  emitState(result.participant.quizId)
  return res.status(201).json(result)
}))

api.get('/participants', asyncRoute((req, res) => {
  const quizId = req.query.quizId ? Number(req.query.quizId) : null
  const rows = quizId
    ? db.prepare('SELECT * FROM participants WHERE quiz_id = ? ORDER BY joined_at ASC').all(quizId)
    : db.prepare('SELECT * FROM participants ORDER BY joined_at DESC').all()
  const quizzes = new Map(listQuizzes().map((quiz) => [quiz.id, quiz]))
  return res.json(
    rows.map((row) => ({
      id: row.id,
      participantId: row.participant_id,
      name: row.name,
      quizId: row.quiz_id,
      quizTitle: quizzes.get(row.quiz_id)?.title ?? 'Unknown quiz',
      isAI: Boolean(row.is_ai),
      aiAccuracy: row.is_ai ? Number(row.ai_accuracy) || 0 : null,
      totalScore: row.total_score,
      correct: db.prepare('SELECT COUNT(*) AS count FROM answers WHERE participant_id = ? AND is_correct = 1').get(row.id).count,
      completionTimeMs: row.completion_time_ms,
      finalRank: row.final_rank,
      joinedAt: row.joined_at,
      quizStatus: quizzes.get(row.quiz_id)?.status ?? 'unknown',
    })),
  )
}))

api.get('/participants/:id/result', asyncRoute((req, res) => {
  const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(Number(req.params.id))
  if (!participant) throw Object.assign(new Error('Participant not found.'), { status: 404 })
  const final = getFinalResult(participant.quiz_id)
  const entry = final?.participants.find((item) => item.participantId === participant.participant_id)
  if (!entry) throw Object.assign(new Error('Results are not available yet.'), { status: 404 })
  return res.json({ ...entry, quizTitle: final.quizTitle, quizId: participant.quiz_id, sessionToken: participant.session_token })
}))

/* --------------------------------- hosting -------------------------------- */

api.get('/host/:id/state', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const row = getQuizRow(id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKeyOf(req) !== row.owner_key) throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  return res.json(buildHostState(row))
}))

// Specific route must come before the generic /:action handler below.
api.post('/host/:id/reveal-player', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const ownerKey = ownerKeyOf(req)
  return res.json(revealPlayer(id, ownerKey, req.body?.participantId))
}))

api.post('/host/:id/:action', asyncRoute((req, res) => {
  const id = Number(req.params.id)
  const action = req.params.action
  const ownerKey = ownerKeyOf(req)
  let result
  switch (action) {
    case 'start':
      result = startQuiz(id, ownerKey)
      break
    case 'pause':
      result = pauseQuiz(id, ownerKey)
      break
    case 'resume':
      result = resumeQuiz(id, ownerKey)
      break
    case 'reveal':
      result = revealAnswer(id, ownerKey)
      break
    case 'next':
      result = advanceQuestion(id, ownerKey)
      break
    case 'end':
      result = endQuiz(id, ownerKey)
      break
    case 'registration':
      result = setRegistration(id, req.body?.open === true, ownerKey)
      break
    case 'kick':
      result = kickParticipant(id, ownerKey, req.body?.participantId)
      break
    case 'add-ai':
      result = addAIPlayers(id, ownerKey, req.body)
      break
    case 'remove-ai':
      result = removeAIPlayer(id, ownerKey, req.body?.participantId)
      break
    case 'remove-all-ai':
      result = removeAIPlayers(id, ownerKey)
      break
    default:
      throw Object.assign(new Error('Unknown organizer action.'), { status: 404 })
  }
  return res.json(result)
}))

/* ---------------------------------- play ---------------------------------- */

api.get('/play/:token/identity', asyncRoute((req, res) => {
  const participant = db.prepare('SELECT * FROM participants WHERE session_token = ?').get(req.params.token)
  if (!participant) throw Object.assign(new Error('Participant session is no longer valid.'), { status: 404 })
  return res.json({
    quizId: participant.quiz_id,
    participantId: participant.participant_id,
    name: participant.name,
  })
}))

api.get('/play/:token/state', asyncRoute((req, res) => {
  const participant = db.prepare('SELECT * FROM participants WHERE session_token = ?').get(req.params.token)
  if (!participant) throw Object.assign(new Error('Participant session is no longer valid.'), { status: 404 })
  const row = getQuizRow(participant.quiz_id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  const state = buildParticipantState(row, req.params.token)
  // Host state is useful for the results view but never sent to participants.
  return res.json(state)
}))

api.post('/play/:token/answer', asyncRoute((req, res) => {
  const participant = db.prepare('SELECT * FROM participants WHERE session_token = ?').get(req.params.token)
  if (!participant) throw Object.assign(new Error('Participant session is no longer valid.'), { status: 404 })
  return res.json(submitAnswer(participant.quiz_id, req.params.token, Number(req.body?.optionId)))
}))

// Sent with sendBeacon/keepalive when a player leaves the quiz tab or window.
api.post('/play/:token/violation', asyncRoute((req, res) => {
  const participant = db.prepare('SELECT * FROM participants WHERE session_token = ?').get(req.params.token)
  if (!participant) throw Object.assign(new Error('Participant session is no longer valid.'), { status: 404 })
  return res.json(recordViolation(
    participant.quiz_id,
    req.params.token,
    req.body?.type,
    req.body?.detail,
  ))
}))

/* --------------------------------- results -------------------------------- */

api.get('/results', (_req, res) => {
  const rows = db
    .prepare("SELECT * FROM quizzes WHERE status = 'completed' ORDER BY ended_at DESC")
    .all()
  res.json(
    rows.map((row) => {
      const winner = db
        .prepare('SELECT name, participant_id, total_score FROM participants WHERE quiz_id = ? ORDER BY final_rank ASC LIMIT 1')
        .get(row.id)
      return {
        id: row.id,
        title: row.title,
        category: row.category,
        mode: row.mode === 'competitive' ? 'competitive' : 'casual',
        endedAt: row.ended_at,
        participantCount: db.prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ?').get(row.id).count,
        winner,
      }
    }),
  )
})

api.get('/results/:quizId', asyncRoute((req, res) => {
  const result = getFinalResult(Number(req.params.quizId))
  if (!result) throw Object.assign(new Error('Results not found.'), { status: 404 })
  return res.json(result)
}))

api.get('/results/:quizId/question/:position', asyncRoute((req, res) => {
  const quizId = Number(req.params.quizId)
  const position = Number(req.params.position)
  const round = position - 1
  const records = db
    .prepare('SELECT payload FROM question_results WHERE quiz_id = ? AND round_index = ? ORDER BY id')
    .all(quizId, round)
  if (!records.length) throw Object.assign(new Error('This question has not been revealed yet.'), { status: 409 })
  return res.json(records.map((record) => JSON.parse(record.payload)))
}))
