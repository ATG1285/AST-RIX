import { db, getQuestionResult, nextParticipantNumber, withTransaction } from './db.js'
import {
  getQuestions, getQuizRow, MODE_COMPETITIVE, QUESTION_COUNT,
  roundCountForMode, serializeQuiz,
} from './models.js'
import {
  calculateEarnedPoints, isBonusQuestion, bonusMultiplierOf, multiplierBps, multiplierPercent,
} from './scoring.js'
import { formatParticipantId, normalizeName, randomToken, safeJsonParse } from './utils.js'

let io = null

const roomKey = (quizId) => `quiz:${quizId}`

const AI_MAX_PLAYERS_PER_REQUEST = 20
const AI_MIN_DELAY_MS = 700
const AI_MAX_DELAY_MS = 3000

export function attachIO(ioInstance) {
  io = ioInstance
}

function isCompetitive(row) {
  return row?.mode === MODE_COMPETITIVE
}

function roundCountOf(row) {
  return roundCountForMode(row?.mode)
}

function perRoundOf(row) {
  return Math.max(1, Number(row?.question_count) || QUESTION_COUNT)
}

function totalQuestionsOf(row) {
  return perRoundOf(row) * roundCountOf(row)
}

function roundBoundsOf(row, globalIndex) {
  const perRound = perRoundOf(row)
  const round = Math.max(0, Math.floor((Number(globalIndex) || 0) / perRound))
  const start = round * perRound
  return { round, start, end: start + perRound - 1 }
}

function currentRoundOf(row) {
  return roundBoundsOf(row, row.current_question).round
}

/** How many of the configured question blocks actually took place. */
function playedQuestionCountOf(row) {
  if (!row || row.current_question < 0) return 0
  return Math.min(totalQuestionsOf(row), (currentRoundOf(row) + 1) * perRoundOf(row))
}

function antiCheatEnabled(row) {
  // Tournament rules force punishment on even for rows saved before this update.
  return isCompetitive(row) || row.anti_cheat_enabled !== 0
}

function participantByToken(quizId, token) {
  if (!token) return null
  return db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND session_token = ?').get(quizId, token) || null
}

function questionRow(quizId, index) {
  return db.prepare('SELECT * FROM questions WHERE quiz_id = ? AND position = ?').get(quizId, index + 1) || null
}

function questionById(questionId) {
  return db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId) || null
}

/** The question assigned to one participant for the current global round. */
function participantQuestion(quizId, participantId, round) {
  const assigned = db
    .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = ?')
    .get(quizId, participantId, round)
  return assigned ? questionById(assigned.question_id) : questionRow(quizId, round)
}

/** Every distinct question being played in a round (one per variant). */
function roundQuestionIds(quizId, round) {
  const assigned = db
    .prepare('SELECT DISTINCT question_id FROM participant_question_orders WHERE quiz_id = ? AND round_index = ?')
    .all(quizId, round)
  if (assigned.length) return assigned.map((row) => row.question_id)
  const fallback = questionRow(quizId, round)
  return fallback ? [fallback.id] : []
}

function roundAnswerCounts(quizId, globalIndex) {
  const row = getQuizRow(quizId)
  if (!row) return { answered: 0, total: 0 }
  const bounds = roundBoundsOf(row, globalIndex)
  const competitive = isCompetitive(row)
  // Both modes reveal one global question at a time. Qualification happens at
  // the end of a competitive round, but each question still closes on its own.
  const start = globalIndex
  const end = globalIndex
  const minReached = competitive ? bounds.round + 1 : 1
  // Count only answers submitted for this round's assigned (player, question)
  // pairs. Eliminated players are not waiting to answer in later rounds.
  const answered = db.prepare(`
    SELECT COUNT(*) AS count FROM answers a
    JOIN participant_question_orders o ON o.quiz_id = a.quiz_id
      AND o.participant_id = a.participant_id AND o.question_id = a.question_id
    JOIN participants p ON p.id = a.participant_id
    WHERE a.quiz_id = ? AND o.round_index BETWEEN ? AND ?
      AND p.kicked_at IS NULL AND p.round_reached >= ?
  `).get(quizId, start, end, minReached).count
  // A player barred from this question is not waiting to answer, so they must
  // not prevent the all-answered reveal for everyone else.
  const barred = db.prepare(`
    SELECT COUNT(DISTINCT v.participant_id) AS count FROM participant_violations v
    JOIN participants p ON p.id = v.participant_id
    WHERE v.quiz_id = ? AND v.barred_round BETWEEN ? AND ?
      AND p.kicked_at IS NULL AND p.round_reached >= ?
  `).get(quizId, start, end, minReached).count
  const registered = db
    .prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ? AND kicked_at IS NULL AND round_reached >= ?')
    .get(quizId, minReached).count
  return { answered, total: Math.max(0, registered - barred) }
}

/* ------------------------------- proctoring ------------------------------
 * Leaving the quiz tab or switching windows during a live question is logged,
 * costs half that question's base points, and bars the player from the next
 * question. The penalty forfeits all points available on that question, including
 * a bonus multiplier. Only the first offence in a round carries a penalty;
 * later events are still logged so repeat behaviour is visible to the organizer.
 */

const MISTAKE_LABELS = {
  tab_switch: 'Left the quiz tab / switched tabs',
  window_blur: 'Switched to another window or application',
  app_switch: 'Switched to another window or application',
}

function mistakeLabel(type) {
  return MISTAKE_LABELS[type] || 'Left the quiz during a live question'
}

function activeBan(quizId, participantId, round) {
  if (!Number.isInteger(round) || round < 0) return null
  return db
    .prepare('SELECT * FROM participant_violations WHERE quiz_id = ? AND participant_id = ? AND barred_round = ? ORDER BY penalty_points DESC, id ASC LIMIT 1')
    .get(quizId, participantId, round) || null
}

function punishmentText(violation) {
  if (!violation?.penalty_points) return 'No extra penalty — already penalized for this question'
  const next = violation.barred_round === null || violation.barred_round === undefined
    ? ''
    : `; barred from question ${violation.barred_round + 1}`
  return `−${violation.penalty_points} points on question ${violation.round_index + 1}${next}`
}

export function recordViolation(quizId, token, type, detail) {
  const quiz = getQuizRow(quizId)
  if (!quiz || quiz.status !== 'active' || quiz.phase !== 'question') {
    return { recorded: false, reason: 'inactive' }
  }
  if (!antiCheatEnabled(quiz)) return { recorded: false, reason: 'disabled' }
  const participant = participantByToken(quizId, token)
  if (!participant) return { recorded: false, reason: 'invalid_session' }
  if (participant.kicked_at) return { recorded: false, reason: 'kicked' }
  const round = quiz.current_question
  // Players already barred from this round cannot commit a new offence here.
  if (activeBan(quizId, participant.id, round)) return { recorded: false, reason: 'already_barred' }

  const violationType = MISTAKE_LABELS[type] ? type : 'tab_switch'
  const previous = db
    .prepare('SELECT * FROM participant_violations WHERE quiz_id = ? AND participant_id = ? AND round_index = ? ORDER BY id DESC LIMIT 1')
    .get(quizId, participant.id, round)
  const question = participantQuestion(quizId, participant.id, round)
  const basePoints = Number(question?.base_points) || 100
  const multiplier = question && isBonusQuestion(question) ? bonusMultiplierOf(question) : 1
  const penaltyPoints = previous ? 0 : Math.max(1, Math.round(basePoints * multiplier))
  const nextRound = round + 1
  const { end } = roundBoundsOf(quiz, round)
  const hasNextQuestion = nextRound <= end && nextRound < totalQuestionsOf(quiz)
  const barredRound = previous ? previous.barred_round : (hasNextQuestion ? nextRound : null)
  const now = Date.now()

  withTransaction(() => {
    db.prepare(`
      INSERT INTO participant_violations(quiz_id, participant_id, round_index, question_id,
        violation_type, detail, penalty_points, barred_round, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      quizId, participant.id, round, question?.id ?? null, violationType,
      String(detail || mistakeLabel(violationType)).slice(0, 300),
      penaltyPoints, barredRound, now,
    )
    if (penaltyPoints) {
      db.prepare(`
        UPDATE participants
        SET total_score = MAX(0, total_score - ?), round_score = MAX(0, round_score - ?)
        WHERE id = ?
      `).run(penaltyPoints, penaltyPoints, participant.id)
    }
  })

  emitState(quizId)
  return { recorded: true, penaltyPoints, barredRound, alreadyPenalized: Boolean(previous) }
}

/** Organizer removes a participant. Their identity and flags stay in the log,
 *  but they can no longer answer, appear in counts, or be ranked. */
export function kickParticipant(quizId, ownerKey, participantRef) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  const ref = String(participantRef ?? '')
  const numericRef = /^\d+$/.test(ref) ? Number(ref) : -1
  const participant = db
    .prepare('SELECT * FROM participants WHERE quiz_id = ? AND (participant_id = ? OR id = ?)')
    .get(quizId, ref, numericRef)
  if (!participant) throw new Error('Participant not found in this quiz.')
  if (!participant.kicked_at) {
    db.prepare('UPDATE participants SET kicked_at = ? WHERE id = ?').run(Date.now(), participant.id)
  }
  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

/* -------------------------------- AI players ------------------------------
 * Bots are ordinary participants with a hidden session token and an accuracy
 * percentage. They are created from the host panel only before kickoff, join
 * the same randomized question orders as humans, and submit answers through
 * the normal scoring path so results remain comparable.
 */

function assertPreStart(quizId, action) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (!['draft', 'published'].includes(row.status)) {
    throw new Error(`AI players can only be ${action} before the quiz starts.`)
  }
  return row
}

export function addAIPlayers(quizId, ownerKey, payload = {}) {
  const row = assertPreStart(quizId, 'added')
  assertOwner(row, ownerKey)

  const count = Number(payload.count)
  const accuracy = Number(payload.accuracy)
  if (!Number.isInteger(count) || count < 1 || count > AI_MAX_PLAYERS_PER_REQUEST) {
    throw new Error(`Choose between 1 and ${AI_MAX_PLAYERS_PER_REQUEST} AI players.`)
  }
  if (!Number.isInteger(accuracy) || accuracy < 0 || accuracy > 100) {
    throw new Error('AI accuracy must be a whole number between 0 and 100.')
  }

  const usedNames = new Set(
    db.prepare('SELECT name_normalized FROM participants WHERE quiz_id = ?').all(quizId)
      .map((person) => person.name_normalized),
  )
  withTransaction(() => {
    const insert = db.prepare(`
      INSERT INTO participants(quiz_id, participant_id, name, name_normalized, session_token,
        joined_at, is_ai, ai_accuracy)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `)
    for (let index = 0; index < count; index += 1) {
      let number = 1
      while (usedNames.has(normalizeName(`AI Player ${number}`))) number += 1
      const name = `AI Player ${number}`
      const participantId = formatParticipantId(nextParticipantNumber())
      usedNames.add(normalizeName(name))
      insert.run(quizId, participantId, name, normalizeName(name), randomToken(24), Date.now() + index, accuracy)
    }
  })

  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

function removeAIRecords(quizId, ownerKey, predicate, action) {
  assertPreStart(quizId, action)
  const row = getQuizRow(quizId)
  assertOwner(row, ownerKey)
  withTransaction(() => {
    predicate()
  })
  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

export function removeAIPlayer(quizId, ownerKey, participantRef) {
  return removeAIRecords(quizId, ownerKey, () => {
    const ref = String(participantRef ?? '')
    const numericRef = /^\d+$/.test(ref) ? Number(ref) : -1
    const participant = db
      .prepare('SELECT * FROM participants WHERE quiz_id = ? AND is_ai = 1 AND (participant_id = ? OR id = ?)')
      .get(quizId, ref, numericRef)
    if (!participant) throw new Error('AI player not found in this quiz.')
    db.prepare('DELETE FROM participants WHERE id = ?').run(participant.id)
  }, 'removed')
}

export function removeAIPlayers(quizId, ownerKey) {
  return removeAIRecords(quizId, ownerKey, () => {
    db.prepare('DELETE FROM participants WHERE quiz_id = ? AND is_ai = 1').run(quizId)
  }, 'removed')
}

function aiDelayMs(row) {
  const remaining = row.question_deadline ? Math.max(0, row.question_deadline - Date.now()) : null
  const upper = Math.min(AI_MAX_DELAY_MS, remaining === null ? AI_MAX_DELAY_MS : Math.max(250, remaining * 0.65))
  const lower = Math.min(AI_MIN_DELAY_MS, Math.max(100, upper * 0.35))
  return Math.round(lower + Math.random() * Math.max(1, upper - lower))
}

/** Assigns a due time to every bot still waiting on the live question. */
function scheduleAIAnswers(quizId) {
  const row = getQuizRow(quizId)
  if (!row || row.status !== 'active' || row.phase !== 'question') return
  const bots = db
    .prepare('SELECT * FROM participants WHERE quiz_id = ? AND is_ai = 1 AND kicked_at IS NULL AND active = 1')
    .all(quizId)
  const update = db.prepare('UPDATE participants SET ai_answer_due_at = ? WHERE id = ? AND ai_answer_due_at IS NULL')
  for (const bot of bots) {
    const question = participantQuestion(quizId, bot.id, row.current_question)
    if (!question) continue
    const answered = db
      .prepare('SELECT 1 FROM answers WHERE question_id = ? AND participant_id = ?')
      .get(question.id, bot.id)
    if (answered) continue
    update.run(Date.now() + aiDelayMs(row), bot.id)
  }
}

function aiOptionFor(bot, question) {
  const options = optionRows(question.id)
  if (!options.length) return null
  const accuracy = Math.min(100, Math.max(0, Number(bot.ai_accuracy) || 0))
  if (question.correct_option_id && Math.random() * 100 < accuracy) return question.correct_option_id
  const wrong = question.correct_option_id
    ? options.filter((option) => option.id !== question.correct_option_id)
    : options
  if (!wrong.length) return options[0].id
  return wrong[Math.floor(Math.random() * wrong.length)].id
}

/** Called by the watchdog; `force` is used by tests to skip the random delay. */
export function runAIAnswers(quizId, force = false) {
  const row = getQuizRow(quizId)
  if (!row || row.status !== 'active' || row.phase !== 'question') return 0
  const now = Date.now()
  const bots = force
    ? db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND is_ai = 1 AND kicked_at IS NULL AND active = 1 AND ai_answer_due_at IS NOT NULL').all(quizId)
    : db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND is_ai = 1 AND kicked_at IS NULL AND active = 1 AND ai_answer_due_at IS NOT NULL AND ai_answer_due_at <= ?').all(quizId, now)
  let submitted = 0
  for (const bot of bots) {
    db.prepare('UPDATE participants SET ai_answer_due_at = NULL WHERE id = ?').run(bot.id)
    const current = getQuizRow(quizId)
    if (!current || current.status !== 'active' || current.phase !== 'question') break
    const question = participantQuestion(quizId, bot.id, current.current_question)
    if (!question) continue
    const answered = db
      .prepare('SELECT 1 FROM answers WHERE question_id = ? AND participant_id = ?')
      .get(question.id, bot.id)
    if (answered) continue
    const optionId = aiOptionFor(bot, question)
    if (optionId === null) continue
    try {
      submitAnswer(quizId, bot.session_token, optionId)
      submitted += 1
    } catch {
      // The question may have closed while this bot was queued.
    }
  }
  return submitted
}

function shuffleInPlace(items) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1))
    ;[items[index], items[swap]] = [items[swap], items[index]]
  }
  return items
}

/**
 * Builds one order per participant. Normal questions rotate among normal
 * slots and bonus questions rotate only among bonus slots, so a bonus slot
 * always holds a real bonus question. Rotations keep orders different between
 * participants; a single bonus question never moves.
 */
function composeOrder(questions, normal, bonus, startOffset, used) {
  const normalCount = normal.length
  const bonusCount = bonus.length
  const maxAttempts = Math.max(1, normalCount) + Math.max(1, bonusCount) + 1
  let order = null
  let key = ''
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const offset = startOffset + attempt
    const rotatedNormal = normalCount
      ? normal.map((_, index) => normal[(index + offset) % normalCount])
      : []
    const rotatedBonus = bonusCount
      ? bonus.map((_, index) => bonus[(index + offset) % bonusCount])
      : []
    order = questions.map((slot) => {
      if (isBonusQuestion(slot)) return rotatedBonus.shift() || slot
      return rotatedNormal.shift() || slot
    })
    key = order.map((question) => question.id).join(',')
    if (!used.has(key)) {
      used.add(key)
      return order
    }
  }
  return order
}

/** Builds one fresh question block per tournament round. */
function buildRoundOrders(quizId, round, participants) {
  const row = getQuizRow(quizId)
  if (!row) return
  const perRound = perRoundOf(row)
  const questions = db
    .prepare('SELECT * FROM questions WHERE quiz_id = ? ORDER BY position LIMIT ? OFFSET ?')
    .all(quizId, perRound, round * perRound)
  if (!questions.length) return
  const bonus = shuffleInPlace(questions.filter((question) => isBonusQuestion(question)))
  const normal = shuffleInPlace(questions.filter((question) => !isBonusQuestion(question)))
  const used = new Set()
  const insert = db.prepare(`
    INSERT OR REPLACE INTO participant_question_orders(quiz_id, participant_id, round_index, question_id)
    VALUES (?, ?, ?, ?)
  `)
  participants.forEach((participant, index) => {
    const order = composeOrder(questions, normal, bonus, index, used)
    order.forEach((question, offset) => insert.run(quizId, participant.id, round * perRound + offset, question.id))
  })
}

function buildParticipantOrders(quizId, { participants, onlyRound = null } = {}) {
  const row = getQuizRow(quizId)
  if (!row) return
  const people = participants || db
    .prepare('SELECT * FROM participants WHERE quiz_id = ? AND kicked_at IS NULL ORDER BY joined_at ASC, id ASC')
    .all(quizId)
  const rounds = roundCountOf(row)
  if (onlyRound === null) db.prepare('DELETE FROM participant_question_orders WHERE quiz_id = ?').run(quizId)
  else db.prepare('DELETE FROM participant_question_orders WHERE quiz_id = ? AND round_index BETWEEN ? AND ?')
    .run(quizId, onlyRound * perRoundOf(row), (onlyRound + 1) * perRoundOf(row) - 1)
  const start = onlyRound === null ? 0 : onlyRound
  const end = onlyRound === null ? rounds - 1 : onlyRound
  for (let round = start; round <= end; round += 1) buildRoundOrders(quizId, round, people)
}

function optionRows(questionId) {
  return db.prepare('SELECT id, position, text FROM options WHERE question_id = ? ORDER BY position').all(questionId)
}

function safeQuestion(row, round) {
  if (!row) return null
  return {
    id: row.id,
    // Players see the current round number, not the question's editor position.
    position: round !== undefined ? round + 1 : row.position,
    text: row.text,
    image: row.image,
    basePoints: row.base_points,
    timeLimit: row.time_limit,
    special: isBonusQuestion(row),
    bonus: isBonusQuestion(row),
    bonusMultiplier: bonusMultiplierOf(row),
    options: optionRows(row.id).map((option) => ({ id: option.id, position: option.position, text: option.text })),
  }
}

function hostQuestion(question, round) {
  if (!question) return null
  return {
    ...safeQuestion(question, round),
    correctAnswer: correctOptionFor(question)?.text || '',
    correctOptionId: question.correct_option_id,
  }
}

function timing(row) {
  // One global countdown covers all variants of the round, so it uses the
  // shortest per-question limit among them.
  const limits = row.current_question >= 0
    ? roundQuestionIds(row.id, row.current_question)
      .map((id) => questionById(id)?.time_limit)
      .filter((value) => value !== null && value !== undefined)
    : []
  const duration = limits.length ? Math.min(...limits) : row.question_duration
  return {
    timerEnabled: Boolean(row.timer_enabled),
    deadline: row.question_deadline,
    durationMs: duration * 1000,
    remainingMs: row.question_deadline ? Math.max(0, row.question_deadline - Date.now()) : null,
    nextDueAt: row.next_due_at,
    nextRemainingMs: row.next_due_at ? Math.max(0, row.next_due_at - Date.now()) : null,
    quizRemainingMs: row.quiz_deadline ? Math.max(0, row.quiz_deadline - Date.now()) : null,
    resultDisplayMs: row.result_display_duration * 1000,
  }
}

function correctOptionFor(question) {
  if (!question) return null
  return db
    .prepare('SELECT id, text FROM options WHERE id = ? AND question_id = ?')
    .get(question.correct_option_id, question.id) || null
}

/**
 * Points earned on the current question stay out of a participant's visible
 * score until that question is revealed globally, or privately to them.
 * Completed questions are always globally revealed before advancing, so the
 * current question is the only one that ever needs hiding.
 */
function displayScore(row, participant) {
  if (row.phase !== 'question' || !['active', 'paused'].includes(row.status)) return participant.total_score
  const question = participantQuestion(row.id, participant.id, row.current_question)
  if (!question) return participant.total_score
  const revealed = db
    .prepare('SELECT 1 FROM participant_reveals WHERE quiz_id = ? AND question_id = ? AND participant_id = ?')
    .get(row.id, question.id, participant.id)
  if (revealed) return participant.total_score
  const answer = db
    .prepare('SELECT earned_points FROM answers WHERE question_id = ? AND participant_id = ?')
    .get(question.id, participant.id)
  return Math.max(0, participant.total_score - (answer?.earned_points ?? 0))
}

function displayRoundScore(row, participant) {
  if (row.phase !== 'question' || !['active', 'paused'].includes(row.status)) return participant.round_score
  const question = participantQuestion(row.id, participant.id, row.current_question)
  if (!question) return participant.round_score
  const revealed = db
    .prepare('SELECT 1 FROM participant_reveals WHERE quiz_id = ? AND question_id = ? AND participant_id = ?')
    .get(row.id, question.id, participant.id)
  if (revealed) return participant.round_score
  const answer = db
    .prepare('SELECT earned_points FROM answers WHERE question_id = ? AND participant_id = ?')
    .get(question.id, participant.id)
  return Math.max(0, participant.round_score - (answer?.earned_points ?? 0))
}

function bonusPositions(quizId) {
  return db
    .prepare('SELECT position FROM questions WHERE quiz_id = ? AND is_bonus = 1 ORDER BY position')
    .all(quizId)
    .map((item) => item.position)
}

export function buildParticipantState(row, token) {
  const participant = participantByToken(row.id, token)
  const round = currentRoundOf(row)
  const { start } = roundBoundsOf(row, row.current_question)
  const mode = isCompetitive(row) ? MODE_COMPETITIVE : 'casual'
  const base = {
    context: 'participant',
    serverNow: Date.now(),
    quiz: {
      id: row.id,
      title: row.title,
      description: row.description,
      category: row.category,
      coverImage: row.cover_image,
      instructions: row.instructions,
      status: row.status,
      phase: row.status === 'paused' ? 'paused' : row.phase,
      mode,
      roundCount: roundCountOf(row),
      initialParticipantCount: Number(row.initial_participant_count) || 0,
      roundNumber: round + 1,
      questionsPerRound: perRoundOf(row),
      questionNumberInRound: Math.max(1, row.current_question - start + 1),
      questionNumber: row.current_question + 1,
      totalQuestions: totalQuestionsOf(row),
      bonusQuestions: bonusPositions(row.id),
      antiCheatEnabled: antiCheatEnabled(row),
      theme: {
        primary: row.theme_primary || '#7c5cff',
        secondary: row.theme_secondary || '#38bdf8',
        background: row.theme_background || '#0c1026',
        font: row.theme_font || 'Modern',
      },
      audio: {
        soundEnabled: Boolean(row.sound_enabled),
        musicEnabled: Boolean(row.music_enabled),
      },
      registrationOpen: Boolean(row.registration_open),
      autoProgression: Boolean(row.auto_progression),
    },
    participant: participant
      ? {
          id: participant.id,
          participantId: participant.participant_id,
          name: participant.name,
          totalScore: displayScore(row, participant),
          roundScore: displayRoundScore(row, participant),
          active: participant.active !== 0,
          eliminatedRound: participant.eliminated_round,
          qualifiedFromRound: participant.qualified_from_round,
          roundScores: safeJsonParse(participant.round_scores || '[]'),
          kicked: Boolean(participant.kicked_at),
          isAI: Boolean(participant.is_ai),
        }
      : null,
    question: null,
    myAnswer: null,
    ban: null,
    result: null,
    qualification: null,
    final: null,
    timing: timing(row),
  }

  if (!participant) return { ...base, error: 'Participant session is no longer valid.' }
  if (participant.kicked_at) {
    return {
      ...base,
      phase: 'kicked',
      kicked: true,
      error: 'You have been removed from this quiz by the organizer.',
    }
  }

  if (row.status === 'completed') {
    return { ...base, final: getFinalResult(row.id) }
  }
  if (row.status === 'draft') {
    return { ...base, error: 'This quiz is not open yet.' }
  }
  if (row.status === 'published') {
    return { ...base, phase: 'registration' }
  }
  if (row.status === 'paused') {
    return { ...base, phase: 'paused' }
  }

  if (participant.qualified_from_round && participant.active !== 0) {
    base.qualification = { status: 'qualified', round: participant.qualified_from_round }
  }
  if (isCompetitive(row) && participant.active === 0) {
    return {
      ...base,
      phase: 'eliminated',
      qualification: {
        status: 'eliminated',
        round: participant.eliminated_round || Math.max(1, round),
      },
    }
  }

  if (row.phase === 'question') {
    const banRow = activeBan(row.id, participant.id, row.current_question)
    const ban = banRow
      ? {
          mistake: mistakeLabel(banRow.violation_type),
          round: banRow.round_index + 1,
          barredUntilRound: banRow.barred_round + 1,
          punishment: punishmentText(banRow),
        }
      : null
    const question = banRow ? null : participantQuestion(row.id, participant.id, row.current_question)
    const answer = question
      ? db
        .prepare('SELECT * FROM answers WHERE question_id = ? AND participant_id = ?')
        .get(question.id, participant.id)
      : null
    // A private reveal attaches a personalized result to this participant
    // only. Everyone else still sees no result at all.
    const privatelyRevealed = question
      ? Boolean(db
        .prepare('SELECT 1 FROM participant_reveals WHERE quiz_id = ? AND question_id = ? AND participant_id = ?')
        .get(row.id, question.id, participant.id))
      : false
    return {
      ...base,
      ban,
      question: safeQuestion(question, row.current_question),
      myAnswer: answer
        ? { submitted: true, optionId: answer.option_id, selectedText: answer.selected_text, submittedAt: answer.submitted_at }
        : null,
      result: privatelyRevealed && answer ? individualResult(row.id, participant, question, row.current_question) : null,
    }
  }

  if (row.phase === 'result') {
    const question = participantQuestion(row.id, participant.id, row.current_question)
    const result = getQuestionResult(row.id, question?.id, row.current_question)
    const { end } = roundBoundsOf(row, row.current_question)
    return { ...base, result, roundComplete: row.current_question === end }
  }

  return base
}

export function buildHostState(row) {
  const loaded = db.prepare('SELECT * FROM participants WHERE quiz_id = ?').all(row.id)
  const participants = loaded.sort((a, b) => {
    if (row.status === 'completed') {
      const rankA = a.final_rank ?? Number.MAX_SAFE_INTEGER
      const rankB = b.final_rank ?? Number.MAX_SAFE_INTEGER
      if (rankA !== rankB) return rankA - rankB
    }
    if (b.round_score !== a.round_score) return b.round_score - a.round_score
    return a.joined_at - b.joined_at
  })
  const kickedIds = new Set(participants.filter((person) => person.kicked_at).map((person) => person.participant_id))
  const roundIds = row.current_question >= 0 ? roundQuestionIds(row.id, row.current_question) : []
  const counts = roundAnswerCounts(row.id, row.current_question)
  const results = row.phase === 'result'
    ? roundIds.map((id) => getQuestionResult(row.id, id, row.current_question)).filter(Boolean)
    : []
  const placeholders = roundIds.map(() => '?').join(',')
  const revealedIds = new Set(
    roundIds.length
      ? db
        .prepare(`SELECT DISTINCT participant_id FROM participant_reveals WHERE quiz_id = ? AND question_id IN (${placeholders})`)
        .all(row.id, ...roundIds)
        .map((item) => item.participant_id)
      : [],
  )
  // The organizer sees the answer for every variant of the round, even while
  // the question is live.
  const questionVariants = roundIds.map((id) => hostQuestion(questionById(id), row.current_question)).filter(Boolean)
  const primaryQuestion = questionVariants[0] || null

  // Proctoring: every offence is available to the organizer with the player's
  // name, ID, the mistake, and the punishment that was applied.
  const violations = db
    .prepare(`
      SELECT v.*, p.name, p.participant_id
      FROM participant_violations v
      JOIN participants p ON p.id = v.participant_id
      WHERE v.quiz_id = ?
      ORDER BY v.created_at DESC, v.id DESC
    `)
    .all(row.id)
    .map((item) => ({
      id: item.id,
      name: item.name,
      participantId: item.participant_id,
      kicked: kickedIds.has(item.participant_id),
      round: item.round_index + 1,
      questionText: item.question_id ? questionById(item.question_id)?.text || '' : '',
      mistake: mistakeLabel(item.violation_type),
      detail: item.detail,
      penaltyPoints: item.penalty_points,
      barredRound: item.barred_round === null ? null : item.barred_round + 1,
      punishment: punishmentText(item),
      createdAt: item.created_at,
    }))

  const flags = new Map()
  for (const item of violations) {
    const flag = flags.get(item.participantId) || { count: 0, penaltyPoints: 0, barredRounds: new Set(), latestMistake: '' }
    flag.count += 1
    flag.penaltyPoints += item.penaltyPoints
    flag.latestMistake = flag.latestMistake || item.mistake
    if (item.barredRound !== null) flag.barredRounds.add(item.barredRound - 1)
    flags.set(item.participantId, flag)
  }

  return {
    context: 'host',
    serverNow: Date.now(),
    quiz: {
      ...serializeQuiz(row),
      phase: row.status === 'paused' ? 'paused' : row.phase,
      currentQuestion: row.current_question,
      currentRound: currentRoundOf(row),
      roundNumber: currentRoundOf(row) + 1,
      roundCount: roundCountOf(row),
      questionsPerRound: perRoundOf(row),
      questionNumberInRound: Math.max(1, row.current_question - roundBoundsOf(row, row.current_question).start + 1),
      antiCheatEnabled: antiCheatEnabled(row),
      questionDeadline: row.question_deadline,
      timerEnabled: Boolean(row.timer_enabled),
      roundComplete: row.current_question === roundBoundsOf(row, row.current_question).end,
    },
    participants: participants.map((participant) => {
      const flag = flags.get(participant.participant_id)
      const question = row.current_question >= 0
        ? participantQuestion(row.id, participant.id, row.current_question)
        : null
      const answer = question
        ? db
          .prepare('SELECT is_correct, earned_points, selected_text FROM answers WHERE question_id = ? AND participant_id = ?')
          .get(question.id, participant.id)
        : null
      const revealedCurrent = revealedIds.has(participant.id)
      const visibleNow = revealedCurrent || row.phase === 'result'
      return {
        id: participant.id,
        participantId: participant.participant_id,
        name: participant.name,
        totalScore: participant.total_score,
        roundScore: participant.round_score,
        active: participant.active !== 0,
        eliminatedRound: participant.eliminated_round,
        qualifiedFromRound: participant.qualified_from_round,
        roundScores: safeJsonParse(participant.round_scores || '[]'),
        joinedAt: participant.joined_at,
        kicked: Boolean(participant.kicked_at),
        isAI: Boolean(participant.is_ai),
        aiAccuracy: participant.is_ai ? Number(participant.ai_accuracy) || 0 : null,
        questionId: question?.id ?? null,
        questionText: question?.text ?? null,
        correctAnswer: question ? correctOptionFor(question)?.text || '' : '',
        answeredCurrent: Boolean(answer),
        violationCount: flag?.count || 0,
        penaltyPoints: flag?.penaltyPoints || 0,
        latestMistake: flag?.latestMistake || '',
        barredCurrent: Boolean(flag?.barredRounds.has(row.current_question)),
        revealedCurrent,
        currentStatus: visibleNow && answer ? (answer.is_correct ? 'correct' : 'incorrect') : null,
        currentAnswer: visibleNow && answer ? answer.selected_text : null,
        currentEarned: visibleNow && answer ? answer.earned_points : null,
      }
    }),
    answeredCount: counts.answered,
    waitingCount: Math.max(0, counts.total - counts.answered),
    totalParticipants: counts.total,
    question: primaryQuestion,
    questionVariants,
    violations,
    result: results[0] || null,
    resultVariants: results,
    final: row.status === 'completed' ? getFinalResult(row.id) : null,
    timing: timing(row),
  }
}

export function emitState(quizId) {
  if (!io) return
  const row = getQuizRow(quizId)
  if (!row) return
  const room = io.sockets.adapter.rooms.get(roomKey(quizId))
  if (!room) return
  for (const socketId of room) {
    const socket = io.sockets.sockets.get(socketId)
    if (!socket) continue
    const state =
      socket.data.role === 'host'
        ? buildHostState(row)
        : buildParticipantState(row, socket.data.token)
    socket.emit('state', state)
  }
}

function emitTick() {
  if (!io) return
  io.emit('server:tick', { serverNow: Date.now() })
}

function assertOwner(row, ownerKey) {
  if (!ownerKey || ownerKey !== row.owner_key) {
    throw Object.assign(new Error('Organizer access key is invalid.'), { status: 403 })
  }
}

export function setRegistration(quizId, open, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  if (['active', 'paused', 'completed'].includes(row.status)) {
    throw new Error('Registration cannot be changed once the quiz has started.')
  }
  db.prepare('UPDATE quizzes SET registration_open = ?, updated_at = ? WHERE id = ?').run(open ? 1 : 0, Date.now(), quizId)
  emitState(quizId)
  return serializeQuiz(getQuizRow(quizId))
}

export function startQuiz(quizId, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  if (!['draft', 'published'].includes(row.status)) throw new Error('This quiz has already been started.')
  const count = db.prepare('SELECT COUNT(*) AS count FROM questions WHERE quiz_id = ?').get(quizId).count
  const expected = totalQuestionsOf(row)
  if (count !== expected) {
    const detail = isCompetitive(row)
      ? `${perRoundOf(row)} questions per round × ${roundCountOf(row)} rounds`
      : `${perRoundOf(row)} questions`
    throw new Error(`A ${isCompetitive(row) ? 'competitive' : 'casual'} quiz needs exactly ${expected} questions before it can start (${detail}).`)
  }
  const participants = db.prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ? AND kicked_at IS NULL').get(quizId).count
  if (participants < 1) throw new Error('At least one participant must register before starting the quiz.')

  const now = Date.now()
  const duration = row.question_duration * 1000
  withTransaction(() => {
    db.prepare(`
      UPDATE quizzes SET status = 'active', phase = 'question', current_question = 0,
        current_round = 0, initial_participant_count = ?, registration_open = 0,
        started_at = ?, question_deadline = ?, quiz_deadline = ?,
        quiz_remaining_ms = ?, question_remaining_ms = ?, next_due_at = NULL,
        next_remaining_ms = NULL, updated_at = ?
      WHERE id = ?
    `).run(
      participants,
      now,
      row.timer_enabled ? now + duration : null,
      row.timer_enabled ? now + row.total_quiz_duration * 1000 : null,
      row.total_quiz_duration * 1000,
      duration,
      now,
      quizId,
    )
    db.prepare(`
      UPDATE participants SET active = 1, round_score = 0, round_reached = 1,
        eliminated_round = NULL, qualified_from_round = NULL, round_scores = '[]',
        completion_time_ms = NULL, final_rank = NULL
      WHERE quiz_id = ?
    `).run(quizId)
    buildParticipantOrders(quizId)
  })
  scheduleAIAnswers(quizId)
  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

export function pauseQuiz(quizId, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  if (row.status !== 'active') throw new Error('Only a running quiz can be paused.')
  const now = Date.now()
  const questionRemaining = row.question_deadline ? Math.max(0, row.question_deadline - now) : row.question_remaining_ms
  const nextRemaining = row.next_due_at ? Math.max(0, row.next_due_at - now) : row.next_remaining_ms
  const quizRemaining = row.quiz_deadline ? Math.max(0, row.quiz_deadline - now) : row.quiz_remaining_ms
  withTransaction(() => {
    db.prepare(`
      UPDATE quizzes SET status = 'paused', question_deadline = NULL, quiz_deadline = NULL,
        quiz_remaining_ms = ?, question_remaining_ms = ?,
        next_due_at = NULL, next_remaining_ms = ?, updated_at = ? WHERE id = ?
    `).run(quizRemaining, questionRemaining, nextRemaining, now, quizId)
    db.prepare('UPDATE participants SET ai_answer_due_at = NULL WHERE quiz_id = ? AND is_ai = 1').run(quizId)
  })
  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

export function resumeQuiz(quizId, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  if (row.status !== 'paused') throw new Error('Only a paused quiz can be resumed.')
  const now = Date.now()
  const deadline = row.phase === 'question' && row.timer_enabled ? now + (row.question_remaining_ms ?? row.question_duration * 1000) : null
  const nextDueAt = row.phase === 'result' && row.auto_progression ? now + (row.next_remaining_ms ?? row.result_display_duration * 1000) : null
  const quizDeadline = row.timer_enabled
    ? now + (row.quiz_remaining_ms ?? row.total_quiz_duration * 1000)
    : null
  withTransaction(() => {
    db.prepare(`
      UPDATE quizzes SET status = 'active', question_deadline = ?, quiz_deadline = ?,
        next_due_at = ?, updated_at = ? WHERE id = ?
    `).run(deadline, quizDeadline, nextDueAt, now, quizId)
  })
  scheduleAIAnswers(quizId)
  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

export function submitAnswer(quizId, token, optionId) {
  let allAnswered = false
  withTransaction(() => {
    const row = getQuizRow(quizId)
    if (!row || row.status !== 'active' || row.phase !== 'question') {
      throw new Error('Answers are not being accepted right now.')
    }
    const participant = participantByToken(quizId, token)
    if (!participant) throw new Error('Participant session is no longer valid.')
    if (participant.kicked_at) throw new Error('You have been removed from this quiz by the organizer.')
    if (isCompetitive(row) && participant.active === 0) {
      throw new Error('Your run ended in an earlier round; you are no longer in this competition.')
    }
    if (activeBan(quizId, participant.id, row.current_question)) {
      throw new Error('You are barred from this question because you left the quiz during the previous question.')
    }

    const question = participantQuestion(quizId, participant.id, row.current_question)
    if (!question) throw new Error('Question is unavailable.')

    const existing = db
      .prepare('SELECT 1 FROM answers WHERE question_id = ? AND participant_id = ?')
      .get(question.id, participant.id)
    if (existing) throw new Error('You have already submitted an answer for this question.')

    const option = db.prepare('SELECT * FROM options WHERE id = ? AND question_id = ?').get(optionId, question.id)
    if (!option) throw new Error('Please select one of the available answers.')

    const isCorrect = option.id === question.correct_option_id
    let answerOrder = null
    let points = { earnedPoints: 0, multiplierBps: 0, specialMultiplier: 1 }

    if (isCorrect) {
      const assigned = db
        .prepare('SELECT 1 FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = ? AND question_id = ?')
        .get(quizId, participant.id, row.current_question, question.id)
      // Speed ranking is global for the round, even though players see
      // different question variants.
      const correctCount = assigned
        ? db.prepare(`
            SELECT COUNT(*) AS count FROM answers a
            JOIN participant_question_orders o ON o.quiz_id = a.quiz_id
              AND o.participant_id = a.participant_id AND o.question_id = a.question_id
            WHERE a.quiz_id = ? AND o.round_index = ? AND a.is_correct = 1
          `).get(quizId, row.current_question).count
        : db.prepare('SELECT COUNT(*) AS count FROM answers WHERE question_id = ? AND is_correct = 1')
          .get(question.id).count
      answerOrder = correctCount + 1
      points = calculateEarnedPoints({
        basePoints: question.base_points,
        answerOrder,
        special: isBonusQuestion(question),
        multiplier: bonusMultiplierOf(question),
      })
    }

    db.prepare(`
      INSERT INTO answers(quiz_id, question_id, participant_id, option_id, selected_text,
        is_correct, answer_order, base_points, multiplier_bps, special_multiplier, earned_points, submitted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      quizId,
      question.id,
      participant.id,
      option.id,
      option.text,
      isCorrect ? 1 : 0,
      answerOrder,
      question.base_points,
      points.multiplierBps,
      points.specialMultiplier,
      points.earnedPoints,
      Date.now(),
    )

    db.prepare(`
      UPDATE participants SET total_score = total_score + ?, round_score = round_score + ? WHERE id = ?
    `).run(points.earnedPoints, points.earnedPoints, participant.id)

    const counts = roundAnswerCounts(quizId, row.current_question)
    allAnswered = counts.total > 0 && counts.answered >= counts.total
  })

  emitState(quizId)
  if (allAnswered) closeQuestion(quizId, 'all_answered')
  // Deliberately does not reveal whether the answer was correct.
  return { submitted: true }
}

function questionBasePayload(question, reason, now, round) {
  const quizRow = question?.quiz_id ? getQuizRow(question.quiz_id) : null
  const bounds = quizRow && round !== undefined ? roundBoundsOf(quizRow, round) : null
  return {
    questionNumber: round !== undefined ? round + 1 : question.position,
    roundNumber: bounds ? bounds.round + 1 : 1,
    questionNumberInRound: bounds ? round - bounds.start + 1 : (round !== undefined ? round + 1 : question.position),
    questionText: question.text,
    questionImage: question.image,
    questionId: question.id,
    correctAnswer: correctOptionFor(question)?.text || '',
    correctOptionId: question.correct_option_id,
    basePoints: question.base_points,
    special: isBonusQuestion(question),
    bonus: isBonusQuestion(question),
    specialMultiplier: isBonusQuestion(question) ? bonusMultiplierOf(question) : 1,
    bonusMultiplier: bonusMultiplierOf(question),
    reason,
    revealedAt: now,
  }
}

function resultEntry(participant, answer, question, round) {
  const penaltyPoints = Number(
    db.prepare(`
      SELECT COALESCE(SUM(penalty_points), 0) AS total
      FROM participant_violations WHERE quiz_id = ? AND participant_id = ? AND round_index = ?
    `).get(participant.quiz_id, participant.id, round ?? question.position - 1).total,
  ) || 0
  const grossPoints = answer ? answer.earned_points : 0
  return {
    participantId: participant.participant_id,
    name: participant.name,
    status: !answer ? 'unanswered' : answer.is_correct ? 'correct' : 'incorrect',
    submittedAnswer: answer ? answer.selected_text : null,
    answerOrder: answer && answer.is_correct ? answer.answer_order : null,
    multiplierBps: answer && answer.is_correct ? answer.multiplier_bps : 0,
    multiplierPercent: answer && answer.is_correct ? multiplierPercent(answer.multiplier_bps) : 0,
    specialMultiplier: answer && answer.is_correct ? answer.special_multiplier : 1,
    basePoints: question.base_points,
    grossPoints,
    penaltyPoints,
    earnedPoints: Math.max(0, grossPoints - penaltyPoints),
    submittedAt: answer ? answer.submitted_at : null,
    roundScore: participant.round_score,
    totalScore: participant.total_score,
  }
}

function allResultEntries(quizId, question, round) {
  const quizRow = getQuizRow(quizId)
  const answers = db.prepare('SELECT * FROM answers WHERE question_id = ?').all(question.id)
  const answerByParticipant = new Map(answers.map((answer) => [answer.participant_id, answer]))
  const assigned = round === undefined
    ? []
    : db
      .prepare('SELECT participant_id FROM participant_question_orders WHERE quiz_id = ? AND round_index = ? AND question_id = ?')
      .all(quizId, round, question.id)
  // Casual quizzes never advance `round_reached`, so only tournament rounds
  // use it to exclude players who were already eliminated.
  const minReached = isCompetitive(quizRow) && round !== undefined
    ? roundBoundsOf(quizRow, round).round + 1
    : 1
  const participants = assigned.length
    ? db.prepare(`
        SELECT p.* FROM participants p
        JOIN participant_question_orders o ON o.participant_id = p.id AND o.quiz_id = p.quiz_id
        WHERE p.quiz_id = ? AND p.kicked_at IS NULL AND p.round_reached >= ?
          AND o.round_index = ? AND o.question_id = ?
      `).all(quizId, minReached, round, question.id)
    : db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND kicked_at IS NULL').all(quizId)
  const entries = participants.map((participant) =>
    resultEntry(participant, answerByParticipant.get(participant.id), question, round))
  entries.sort((a, b) => {
    if (b.earnedPoints !== a.earnedPoints) return b.earnedPoints - a.earnedPoints
    const aOrder = a.answerOrder ?? Number.MAX_SAFE_INTEGER
    const bOrder = b.answerOrder ?? Number.MAX_SAFE_INTEGER
    return aOrder - bOrder
  })
  entries.forEach((entry, index) => {
    entry.rank = index + 1
  })
  return entries
}

/** A result payload containing only the revealed participant's own row. */
function individualResult(quizId, participant, question, round) {
  const answer = db
    .prepare('SELECT * FROM answers WHERE question_id = ? AND participant_id = ?')
    .get(question.id, participant.id)
  const entry = resultEntry(participant, answer, question, round)
  entry.rank = 1
  return {
    ...questionBasePayload(question, 'individual', Date.now(), round),
    personalized: true,
    correctCount: entry.status === 'correct' ? 1 : 0,
    incorrectCount: entry.status === 'incorrect' ? 1 : 0,
    unansweredCount: 0,
    entries: [entry],
  }
}

export function closeQuestion(quizId, reason = 'timer') {
  let payload = null
  withTransaction(() => {
    const row = getQuizRow(quizId)
    if (!row || row.phase !== 'question' || row.status !== 'active') return
    const ids = roundQuestionIds(quizId, row.current_question)
    if (!ids.length) return

    const now = Date.now()
    const insert = db.prepare(`
      INSERT OR IGNORE INTO question_results(quiz_id, round_index, question_id, calculated_at, revealed_at, payload)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    const findExisting = db.prepare('SELECT payload FROM question_results WHERE quiz_id = ? AND round_index = ? AND question_id = ?')

    for (const id of ids) {
      const question = questionById(id)
      if (!question) continue
      const existing = findExisting.get(quizId, row.current_question, id)
      if (existing) {
        if (!payload) payload = JSON.parse(existing.payload)
        continue
      }
      const entries = allResultEntries(quizId, question, row.current_question)
      const built = {
        ...questionBasePayload(question, reason, now, row.current_question),
        roundComplete: row.current_question === roundBoundsOf(row, row.current_question).end,
        correctCount: entries.filter((entry) => entry.status === 'correct').length,
        incorrectCount: entries.filter((entry) => entry.status === 'incorrect').length,
        unansweredCount: entries.filter((entry) => entry.status === 'unanswered').length,
        entries,
      }
      insert.run(quizId, row.current_question, id, now, now, JSON.stringify(built))
      if (!payload) payload = built
    }
    if (!payload) return

    // Bots from this question are finished; the next question gets fresh due times.
    db.prepare('UPDATE participants SET ai_answer_due_at = NULL WHERE quiz_id = ? AND is_ai = 1').run(quizId)
    const nextDueAt = row.auto_progression ? now + row.result_display_duration * 1000 : null
    db.prepare(`
      UPDATE quizzes SET phase = 'result', question_deadline = NULL, question_remaining_ms = NULL,
        next_due_at = ?, next_remaining_ms = ?, updated_at = ? WHERE id = ?
    `).run(nextDueAt, row.result_display_duration * 1000, now, quizId)
  })

  if (payload) emitState(quizId)
  return payload
}

/**
 * Organizer-triggered reveal. The answer stays hidden from players until the
 * organizer presses Reveal, everyone has answered, or the timer expires.
 */
export function revealAnswer(quizId, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  if (row.status !== 'active' || row.phase !== 'question') {
    throw new Error('There is no active question to reveal.')
  }
  const payload = closeQuestion(quizId, 'host')
  if (!payload) throw new Error('This question has already been revealed.')
  return buildHostState(getQuizRow(quizId))
}

/**
 * Privately reveal the current question to one participant who has answered.
 * The quiz stays in the question phase so every other player remains blind.
 */
export function revealPlayer(quizId, ownerKey, participantRef) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  assertOwner(row, ownerKey)
  if (row.status !== 'active' || row.phase !== 'question') {
    throw new Error('There is no active question to reveal.')
  }
  const ref = String(participantRef ?? '')
  const numericRef = /^\d+$/.test(ref) ? Number(ref) : -1
  const participant = db
    .prepare('SELECT * FROM participants WHERE quiz_id = ? AND (participant_id = ? OR id = ?)')
    .get(row.id, ref, numericRef)
  if (!participant) throw new Error('Participant not found in this quiz.')
  const question = participantQuestion(quizId, participant.id, row.current_question)
  if (!question) throw new Error('Question is unavailable.')
  const answer = db
    .prepare('SELECT 1 FROM answers WHERE question_id = ? AND participant_id = ?')
    .get(question.id, participant.id)
  if (!answer) throw new Error('This participant has not answered the current question yet.')

  db.prepare(`
    INSERT OR IGNORE INTO participant_reveals(quiz_id, question_id, participant_id, revealed_at)
    VALUES (?, ?, ?, ?)
  `).run(quizId, question.id, participant.id, Date.now())

  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

function roundCompletionMs(quizId, participant, start, end) {
  const last = db.prepare(`
    SELECT MAX(a.submitted_at) AS last FROM answers a
    JOIN participant_question_orders o ON o.quiz_id = a.quiz_id
      AND o.participant_id = a.participant_id AND o.question_id = a.question_id
    WHERE a.quiz_id = ? AND a.participant_id = ? AND o.round_index BETWEEN ? AND ?
  `).get(quizId, participant.id, start, end).last
  return last || Date.now()
}

function recordRoundHistory(participant, stage, score) {
  const history = safeJsonParse(participant.round_scores || '[]')
  if (!Array.isArray(history)) history.length = 0
  if (history.length < stage + 1) history.push(score)
  return JSON.stringify(history.slice(0, stage + 1))
}

/** Keeps the top players for the next stage using only this round's score. */
function qualifyRound(row, stage) {
  const perRound = perRoundOf(row)
  const start = stage * perRound
  const end = start + perRound - 1
  const played = db.prepare(`
    SELECT * FROM participants
    WHERE quiz_id = ? AND kicked_at IS NULL AND round_reached >= ?
  `).all(row.id, stage + 1)
  const ranked = played
    .filter((participant) => participant.active !== 0)
    .map((participant) => ({ participant, completion: roundCompletionMs(row.id, participant, start, end) }))
    .sort((a, b) => {
      if (b.participant.round_score !== a.participant.round_score) return b.participant.round_score - a.participant.round_score
      if (a.completion !== b.completion) return a.completion - b.completion
      return a.participant.joined_at - b.participant.joined_at
    })

  const initialCount = Number(row.initial_participant_count) || played.length
  const smallField = initialCount <= 40
  let limit
  if (stage === 0) {
    // More than 40 competitors: the first cut is the top 10%. Smaller
    // tournaments go straight to the top 4.
    limit = smallField
      ? Math.min(4, ranked.length)
      : Math.max(1, Math.ceil(ranked.length * 0.1))
  } else if (stage === 1) {
    // With 40 or fewer players this is the top-2 cut; larger fields still
    // narrow to four before their top-2 semi-final.
    limit = Math.min(smallField ? 2 : 4, ranked.length)
  } else {
    // Only the large-field semi-final reaches this stage.
    limit = Math.min(2, ranked.length)
  }
  const qualified = new Set(ranked.slice(0, limit).map((item) => item.participant.id))

  for (const participant of played) {
    const history = recordRoundHistory(participant, stage, participant.round_score)
    if (qualified.has(participant.id)) {
      db.prepare(`
        UPDATE participants SET active = 1, round_reached = ?, qualified_from_round = ?,
          round_score = 0, round_scores = ? WHERE id = ?
      `).run(stage + 2, stage + 1, history, participant.id)
    } else {
      db.prepare(`
        UPDATE participants SET active = 0, eliminated_round = COALESCE(eliminated_round, ?),
          round_scores = ? WHERE id = ?
      `).run(stage + 1, history, participant.id)
      db.prepare(`
        DELETE FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index > ?
      `).run(row.id, participant.id, end)
    }
  }
  return qualified.size
}

export function advanceQuestion(quizId, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKey !== undefined) assertOwner(row, ownerKey)
  if (row.status !== 'active' || row.phase !== 'result') throw new Error('There is no result ready to advance from.')

  let finished = false
  withTransaction(() => {
    const current = getQuizRow(quizId)
    if (current.status !== 'active' || current.phase !== 'result') return
    const perRound = perRoundOf(current)
    const bounds = roundBoundsOf(current, current.current_question)
    const nextIndex = current.current_question + 1
    if (nextIndex >= totalQuestionsOf(current)) {
      finished = true
      return
    }
    const atRoundEnd = current.current_question === bounds.end
    if (isCompetitive(current) && atRoundEnd && (
      bounds.round === roundCountOf(current) - 1
      || (bounds.round === 2 && (Number(current.initial_participant_count) || 0) <= 40)
    )) {
      // The final round ends only after every question in it has been played.
      finished = true
      return
    }

    let targetIndex = nextIndex
    let targetRound = bounds.round
    if (isCompetitive(current) && nextIndex === bounds.end + 1) {
      qualifyRound(current, bounds.round)
      targetRound = bounds.round + 1
      targetIndex = targetRound * perRound
    }
    const limits = roundQuestionIds(quizId, targetIndex)
      .map((id) => questionById(id)?.time_limit)
      .filter((value) => value !== null && value !== undefined)
    const duration = (limits.length ? Math.min(...limits) : current.question_duration) * 1000
    const now = Date.now()
    db.prepare(`
      UPDATE quizzes SET current_question = ?, current_round = ?, phase = 'question',
        question_deadline = ?, question_remaining_ms = ?, next_due_at = NULL,
        next_remaining_ms = NULL, updated_at = ?
      WHERE id = ?
    `).run(targetIndex, targetRound, current.timer_enabled ? now + duration : null, duration, now, quizId)
  })

  if (finished) {
    endQuiz(quizId)
    return buildHostState(getQuizRow(quizId))
  }
  scheduleAIAnswers(quizId)
  emitState(quizId)
  return buildHostState(getQuizRow(quizId))
}

export function getFinalResult(quizId) {
  const row = getQuizRow(quizId)
  if (!row) return null
  const competitive = isCompetitive(row)
  const perRound = perRoundOf(row)
  const playedCount = playedQuestionCountOf(row)
  const participants = db
    .prepare('SELECT * FROM participants WHERE quiz_id = ? AND kicked_at IS NULL ORDER BY final_rank ASC, total_score DESC, completion_time_ms ASC')
    .all(quizId)

  const answerRows = db.prepare('SELECT * FROM answers WHERE quiz_id = ?').all(quizId)
  const answersByParticipant = new Map()
  for (const answer of answerRows) {
    if (!answersByParticipant.has(answer.participant_id)) answersByParticipant.set(answer.participant_id, [])
    answersByParticipant.get(answer.participant_id).push(answer)
  }

  const allQuestions = getQuestions(quizId)
  const questionByIdMap = new Map(allQuestions.map((question) => [question.id, question]))

  const list = participants.map((participant) => {
    const answers = answersByParticipant.get(participant.id) ?? []
    const orderRows = db
      .prepare('SELECT round_index, question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? ORDER BY round_index')
      .all(quizId, participant.id)
    const orderedQuestions = orderRows.length
      ? orderRows.map((row) => questionByIdMap.get(row.question_id)).filter(Boolean)
      : allQuestions
    // Prebuilt orders include later rounds that a player never reached. Only
    // report the question blocks that were actually played in this session.
    const questions = playedCount ? orderedQuestions.slice(0, playedCount) : []
    const byPosition = new Map(answers.map((answer) => [answer.question_id, answer]))
    const questionScores = questions.map((question, index) => {
      const answer = byPosition.get(question.id)
      const roundNumber = competitive ? Math.floor(index / perRound) + 1 : 1
      return {
        questionNumber: index + 1,
        roundNumber,
        questionNumberInRound: competitive ? index % perRound + 1 : index + 1,
        questionText: question.text,
        special: Boolean(question.bonus),
        bonus: Boolean(question.bonus),
        status: !answer ? 'unanswered' : answer.is_correct ? 'correct' : 'incorrect',
        selectedAnswer: answer?.selected_text ?? null,
        answerOrder: answer?.answer_order ?? null,
        multiplierBps: answer?.multiplier_bps ?? 0,
        multiplierPercent: answer?.multiplier_bps ? multiplierPercent(answer.multiplier_bps) : 0,
        specialMultiplier: answer?.special_multiplier ?? (question.bonus ? question.bonusMultiplier : 1),
        basePoints: question.base_points,
        earnedPoints: answer?.earned_points ?? 0,
      }
    })
    const outcome = competitive
      ? participant.final_rank === 1 ? 'winner' : participant.eliminated_round ? 'eliminated' : 'finalist'
      : participant.final_rank === 1 ? 'winner' : 'finished'
    return {
      participantId: participant.participant_id,
      name: participant.name,
      isAI: Boolean(participant.is_ai),
      aiAccuracy: participant.is_ai ? Number(participant.ai_accuracy) || 0 : null,
      rank: participant.final_rank,
      outcome,
      totalScore: participant.total_score,
      roundScore: participant.round_score,
      roundScores: safeJsonParse(participant.round_scores || '[]'),
      roundReached: participant.round_reached,
      eliminatedRound: participant.eliminated_round,
      qualifiedFromRound: participant.qualified_from_round,
      correct: answers.filter((answer) => answer.is_correct).length,
      incorrect: answers.filter((answer) => !answer.is_correct).length,
      unanswered: Math.max(0, questions.length - answers.length),
      completionTimeMs: participant.completion_time_ms,
      questionScores,
    }
  })

  return {
    quizId,
    quizTitle: row.title,
    mode: competitive ? MODE_COMPETITIVE : 'casual',
    roundCount: roundCountOf(row),
    roundsPlayed: competitive ? Math.max(1, currentRoundOf(row) + 1) : 1,
    questionsPerRound: perRound,
    winner: list[0] || null,
    endedAt: row.ended_at,
    startedAt: row.started_at,
    totalQuestions: totalQuestionsOf(row),
    participants: list,
    podium: list.slice(0, 3),
    others: list.slice(3),
  }
}

export function endQuiz(quizId, ownerKey) {
  const row = getQuizRow(quizId)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (ownerKey !== undefined) assertOwner(row, ownerKey)
  if (row.status === 'completed') return getFinalResult(quizId)

  withTransaction(() => {
    const current = getQuizRow(quizId)
    if (current.status === 'completed') return
    const participants = db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND kicked_at IS NULL').all(quizId)
    const now = Date.now()
    const baseTime = current.started_at ?? now
    const stage = currentRoundOf(current)
    const perRound = perRoundOf(current)

    if (isCompetitive(current)) {
      // Every remaining competitor played this round, so append it to their
      // history before converting the current-round score into final ranks.
      const append = db.prepare('UPDATE participants SET round_scores = ? WHERE id = ?')
      for (const participant of participants.filter((person) => person.active !== 0)) {
        append.run(recordRoundHistory(participant, stage, participant.round_score), participant.id)
      }
      const refreshed = db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND kicked_at IS NULL').all(quizId)
      const completionById = new Map(refreshed.map((participant) => {
        const lastStage = participant.eliminated_round
          ? Math.max(0, participant.eliminated_round - 1)
          : stage
        const bounds = roundBoundsOf(current, lastStage * perRound)
        const finishedAt = roundCompletionMs(quizId, participant, bounds.start, bounds.end)
        return [participant.id, Math.max(0, finishedAt - baseTime)]
      }))
      // A later stage always outranks an earlier one. Within the same stage,
      // only that round's score decides the order — never the cumulative total.
      const ordered = [...refreshed].sort((a, b) => {
        const reachedA = a.round_reached ?? 1
        const reachedB = b.round_reached ?? 1
        if (reachedB !== reachedA) return reachedB - reachedA
        if (b.round_score !== a.round_score) return b.round_score - a.round_score
        const timeA = completionById.get(a.id) ?? 0
        const timeB = completionById.get(b.id) ?? 0
        if (timeA !== timeB) return timeA - timeB
        return a.joined_at - b.joined_at
      })
      const updateStmt = db.prepare(`
        UPDATE participants SET completion_time_ms = ?, final_rank = ?, active = ?,
          eliminated_round = ?, qualified_from_round = ? WHERE id = ?
      `)
      ordered.forEach((participant, index) => {
        const isWinner = index === 0
        const eliminatedRound = isWinner
          ? null
          : participant.eliminated_round ?? Math.min(roundCountOf(current), (participant.round_reached ?? 1))
        updateStmt.run(
          completionById.get(participant.id) ?? 0,
          index + 1,
          isWinner ? 1 : 0,
          eliminatedRound,
          isWinner ? stage + 1 : participant.qualified_from_round,
          participant.id,
        )
      })
    } else {
      const durationById = new Map(participants.map((participant) => {
        const last = db
          .prepare('SELECT MAX(submitted_at) AS last FROM answers WHERE participant_id = ? AND quiz_id = ?')
          .get(participant.id, quizId).last
        return [participant.id, Math.max(0, (last ?? now) - baseTime)]
      }))
      const ordered = [...participants].sort((a, b) => {
        if (b.total_score !== a.total_score) return b.total_score - a.total_score
        return (durationById.get(a.id) ?? 0) - (durationById.get(b.id) ?? 0)
      })
      const updateStmt = db.prepare('UPDATE participants SET completion_time_ms = ?, final_rank = ? WHERE id = ?')
      ordered.forEach((participant, index) => {
        updateStmt.run(durationById.get(participant.id) ?? 0, index + 1, participant.id)
      })
    }

    db.prepare(`
      UPDATE quizzes SET status = 'completed', phase = 'ended', ended_at = ?, question_deadline = NULL,
        quiz_deadline = NULL, next_due_at = NULL, updated_at = ? WHERE id = ?
    `).run(now, now, quizId)
  })

  emitState(quizId)
  return getFinalResult(quizId)
}

function watchdog() {
  const now = Date.now()
  let active = []
  try {
    active = db.prepare("SELECT id FROM quizzes WHERE status = 'active'").all()
  } catch {
    return
  }
  for (const { id } of active) {
    try {
      const row = getQuizRow(id)
      if (!row || row.status !== 'active') continue
      if (row.quiz_deadline && row.quiz_deadline <= now) {
        endQuiz(id)
      } else if (row.phase === 'question' && row.timer_enabled && row.question_deadline && row.question_deadline <= now) {
        closeQuestion(id, 'timer')
      } else if (row.phase === 'result' && row.auto_progression && row.next_due_at && row.next_due_at <= now) {
        advanceQuestion(id)
      }
      const current = getQuizRow(id)
      if (current?.status === 'active' && current.phase === 'question') {
        scheduleAIAnswers(id)
        runAIAnswers(id)
      }
    } catch (error) {
      console.error(`[engine] watchdog error for quiz ${id}:`, error.message)
    }
  }
}

export function registerRealtime(ioInstance) {
  attachIO(ioInstance)

  io.on('connection', (socket) => {
    socket.on('subscribe', ({ quizId, role, token, ownerKey } = {}) => {
      const row = getQuizRow(Number(quizId))
      if (!row) {
        socket.emit('state', { error: 'Quiz not found.' })
        return
      }
      let authorized = false
      if (role === 'host' && ownerKey && ownerKey === row.owner_key) authorized = true
      if (role === 'participant' && participantByToken(row.id, token)) authorized = true
      if (!authorized) {
        socket.emit('state', { error: 'Your session could not be verified. Please rejoin the quiz.' })
        return
      }
      socket.data.role = role
      socket.data.quizId = row.id
      socket.data.token = token || null
      socket.join(roomKey(row.id))
      const state = role === 'host' ? buildHostState(row) : buildParticipantState(row, token)
      socket.emit('state', state)
    })

    socket.on('answer', (payload = {}, ack) => {
      try {
        const quizId = Number(payload.quizId ?? socket.data.quizId)
        const result = submitAnswer(quizId, payload.token ?? socket.data.token, Number(payload.optionId))
        if (typeof ack === 'function') ack({ ok: true, ...result })
      } catch (error) {
        if (typeof ack === 'function') ack({ ok: false, error: error.message })
        else socket.emit('action:error', { message: error.message })
      }
    })

    socket.on('host:action', (payload = {}, ack) => {
      try {
        const quizId = Number(payload.quizId ?? socket.data.quizId)
        const ownerKey = payload.ownerKey
        let result
        switch (payload.action) {
          case 'start':
            result = startQuiz(quizId, ownerKey)
            break
          case 'pause':
            result = pauseQuiz(quizId, ownerKey)
            break
          case 'resume':
            result = resumeQuiz(quizId, ownerKey)
            break
          case 'reveal':
            result = revealAnswer(quizId, ownerKey)
            break
          case 'reveal-player':
            result = revealPlayer(quizId, ownerKey, payload.participantId)
            break
          case 'next':
            result = advanceQuestion(quizId, ownerKey)
            break
          case 'end':
            result = endQuiz(quizId, ownerKey)
            break
          case 'registration':
            result = setRegistration(quizId, Boolean(payload.open), ownerKey)
            break
          case 'kick':
            result = kickParticipant(quizId, ownerKey, payload.participantId)
            break
          case 'add-ai':
            result = addAIPlayers(quizId, ownerKey, payload)
            break
          case 'remove-ai':
            result = removeAIPlayer(quizId, ownerKey, payload.participantId)
            break
          case 'remove-all-ai':
            result = removeAIPlayers(quizId, ownerKey)
            break
          default:
            throw new Error('Unknown organizer action.')
        }
        if (typeof ack === 'function') ack({ ok: true, result })
      } catch (error) {
        if (typeof ack === 'function') ack({ ok: false, error: error.message })
        else socket.emit('action:error', { message: error.message })
      }
    })
  })

  const ticker = setInterval(emitTick, 1000)
  ticker.unref()
  const watchdogTimer = setInterval(watchdog, 400)
  watchdogTimer.unref()
  // Run once at boot in case the server restarted during an active question.
  setTimeout(watchdog, 250).unref()
}

export { multiplierBps }
