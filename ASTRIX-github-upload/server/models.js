import { db, newOwnerKey, nextParticipantNumber, uniqueAccessCode, withTransaction } from './db.js'
import { clampInt, formatParticipantId, normalizeName, randomToken } from './utils.js'

export const DEFAULT_QUESTION_COUNT = 20
export const MIN_QUESTION_COUNT = 3
export const MAX_QUESTION_COUNT = 50
export const MODE_CASUAL = 'casual'
export const MODE_COMPETITIVE = 'competitive'
export const COMPETITIVE_ROUNDS = 4
// A competitive quiz needs a fresh set for every round, so the per-round
// ceiling keeps the total within the existing 50-question limit.
export const MAX_COMPETITIVE_PER_ROUND = Math.floor(MAX_QUESTION_COUNT / COMPETITIVE_ROUNDS)
// Kept as a named default for existing callers. Live quizzes use their own
// `question_count` so a creator can run 3, 5, 10, 15 or any other length.
export const QUESTION_COUNT = DEFAULT_QUESTION_COUNT

export function normalizeMode(value) {
  return value === MODE_COMPETITIVE ? MODE_COMPETITIVE : MODE_CASUAL
}

export function roundCountForMode(mode) {
  return normalizeMode(mode) === MODE_COMPETITIVE ? COMPETITIVE_ROUNDS : 1
}

export function maxQuestionsPerRound(mode) {
  return normalizeMode(mode) === MODE_COMPETITIVE ? MAX_COMPETITIVE_PER_ROUND : MAX_QUESTION_COUNT
}

export function requiredQuestionCount(mode, questionsPerRound) {
  return roundCountForMode(mode) * clampInt(questionsPerRound, MIN_QUESTION_COUNT, maxQuestionsPerRound(mode), DEFAULT_QUESTION_COUNT)
}

export function getQuizRow(id) {
  return db.prepare('SELECT * FROM quizzes WHERE id = ?').get(id) || null
}

export function getQuizByCode(code) {
  return db.prepare('SELECT * FROM quizzes WHERE access_code = ?').get(String(code || '').trim().toUpperCase()) || null
}

function optionRows(questionId) {
  return db.prepare('SELECT id, position, text FROM options WHERE question_id = ? ORDER BY position').all(questionId)
}

export function getQuestions(quizId) {
  const rows = db.prepare('SELECT * FROM questions WHERE quiz_id = ? ORDER BY position').all(quizId)
  return rows.map((row) => {
    const options = optionRows(row.id)
    const correctIndex = options.findIndex((option) => option.id === row.correct_option_id)
    return {
      id: row.id,
      position: row.position,
      text: row.text,
      image: row.image,
      basePoints: row.base_points,
      timeLimit: row.time_limit,
      bonus: Boolean(row.is_bonus),
      bonusMultiplier: Number(row.bonus_multiplier) || 2,
      correctIndex,
      options,
    }
  })
}

export function serializeQuiz(row, { includeQuestions = false, includeOwner = false } = {}) {
  if (!row) return null
  const questionCount = db.prepare('SELECT COUNT(*) AS count FROM questions WHERE quiz_id = ?').get(row.id).count
  const participantCount = db.prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ?').get(row.id).count
  const out = {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    coverImage: row.cover_image,
    instructions: row.instructions,
    accessCode: row.access_code,
    status: row.status,
    phase: row.phase,
    registrationOpen: Boolean(row.registration_open),
    // `questionCount` remains the actual number stored for existing callers;
    // competitive creators configure `questionsPerRound` instead.
    questionCount,
    configuredQuestionCount: Number(row.question_count) || questionCount,
    mode: normalizeMode(row.mode),
    roundCount: roundCountForMode(row.mode),
    questionsPerRound: Number(row.question_count) || questionCount,
    requiredQuestionCount: roundCountForMode(row.mode) * (Number(row.question_count) || questionCount),
    antiCheatEnabled: normalizeMode(row.mode) === MODE_COMPETITIVE || row.anti_cheat_enabled !== 0,
    currentRound: Number(row.current_round) || 0,
    initialParticipantCount: Number(row.initial_participant_count) || participantCount,
    participantCount,
    bonusQuestions: db
      .prepare('SELECT position FROM questions WHERE quiz_id = ? AND is_bonus = 1 ORDER BY position')
      .all(row.id)
      .map((item) => item.position),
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
    settings: {
      timerEnabled: Boolean(row.timer_enabled),
      totalQuizDuration: row.total_quiz_duration,
      questionDuration: row.question_duration,
      autoProgression: Boolean(row.auto_progression),
      resultDisplayDuration: row.result_display_duration,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }
  if (includeQuestions) out.questions = getQuestions(row.id)
  if (includeOwner) out.ownerKey = row.owner_key
  return out
}

function normalizeQuestion(raw, index, defaultBasePoints, defaultBonusMultiplier = 2) {
  const text = String(raw?.text ?? '').trim()
  const optionsRaw = Array.isArray(raw?.options) ? raw.options : []
  const options = optionsRaw
    .map((option) => String(option?.text ?? '').trim())
    .filter((textValue) => textValue.length > 0)
    .slice(0, 4)
  const correctIndex = Number.isInteger(raw?.correctIndex) ? raw.correctIndex : Number(raw?.correctIndex)
  const bonusSpecified = raw?.bonus !== undefined || raw?.is_bonus !== undefined
  return {
    position: index + 1,
    text,
    image: String(raw?.image ?? '').trim(),
    basePoints: clampInt(raw?.basePoints, 1, 1000000, defaultBasePoints),
    timeLimit:
      raw?.timeLimit === null || raw?.timeLimit === undefined || raw?.timeLimit === ''
        ? null
        : clampInt(raw.timeLimit, 1, 3600, 30),
    bonus: bonusSpecified ? Boolean(raw.bonus ?? raw.is_bonus) : (index + 1) % 5 === 0,
    bonusMultiplier: clampInt(raw?.bonusMultiplier ?? raw?.bonus_multiplier, 2, 5, defaultBonusMultiplier),
    options,
    correctIndex: Number.isInteger(correctIndex) ? correctIndex : -1,
  }
}

export function validateQuizPayload(payload, { requireComplete = false } = {}) {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid quiz payload.')
  const title = String(payload.title ?? '').trim()
  if (!title) throw new Error('Quiz title is required.')
  if (title.length > 160) throw new Error('Quiz title must be 160 characters or fewer.')

  const settingsRaw = payload.settings ?? {}
  const mode = normalizeMode(payload.mode)
  const roundCount = roundCountForMode(mode)
  const defaultBasePoints = clampInt(payload.defaultBasePoints, 1, 1000000, 100)
  const questionCount = clampInt(
    payload.questionsPerRound ?? payload.questionCount,
    MIN_QUESTION_COUNT,
    maxQuestionsPerRound(mode),
    mode === MODE_COMPETITIVE ? 10 : DEFAULT_QUESTION_COUNT,
  )
  const defaultBonusMultiplier = clampInt(payload.defaultBonusMultiplier, 2, 5, 2)
  const themeRaw = payload.theme ?? {}
  const hex = (value, fallback) => (/^#[0-9a-f]{6}$/i.test(String(value ?? '')) ? String(value) : fallback)
  const font = ['Modern', 'Classic', 'Mono', 'Rounded'].includes(themeRaw.font) ? themeRaw.font : 'Modern'
  const audioRaw = payload.audio ?? {}
  const normalized = {
    title,
    description: String(payload.description ?? '').trim().slice(0, 2000),
    category: String(payload.category ?? '').trim() || 'General',
    coverImage: String(payload.coverImage ?? '').trim(),
    instructions: String(payload.instructions ?? '').trim().slice(0, 4000),
    mode,
    roundCount,
    questionCount,
    // Competitive quizzes always enforce the cheating penalty.
    antiCheatEnabled: mode === MODE_COMPETITIVE || payload.antiCheatEnabled !== false,
    theme: {
      primary: hex(themeRaw.primary, '#7c5cff'),
      secondary: hex(themeRaw.secondary, '#38bdf8'),
      background: hex(themeRaw.background, '#0c1026'),
      font,
    },
    audio: {
      soundEnabled: audioRaw.soundEnabled !== false,
      musicEnabled: audioRaw.musicEnabled !== false,
    },
    settings: {
      timerEnabled: settingsRaw.timerEnabled !== false,
      totalQuizDuration: clampInt(settingsRaw.totalQuizDuration, 60, 21600, 1800),
      questionDuration: clampInt(settingsRaw.questionDuration, 5, 600, 30),
      autoProgression: settingsRaw.autoProgression === true,
      resultDisplayDuration: clampInt(settingsRaw.resultDisplayDuration, 3, 300, 12),
    },
    defaultBasePoints,
    questions: [],
  }

  const rawQuestions = Array.isArray(payload.questions) ? payload.questions : []
  normalized.questions = rawQuestions.map((question, index) =>
    normalizeQuestion(question, index, defaultBasePoints, defaultBonusMultiplier))

  if (requireComplete) {
    const expected = questionCount * roundCount
    if (normalized.questions.length !== expected) {
      const detail = roundCount > 1
        ? `${questionCount} questions per round × ${roundCount} rounds`
        : `${questionCount} questions`
      throw new Error(`A ${mode === MODE_COMPETITIVE ? 'competitive' : 'casual'} quiz must contain exactly ${expected} questions (${detail}).`)
    }
    normalized.questions.forEach((question, index) => {
      const number = index + 1
      if (!question.text) throw new Error(`Question ${number} needs question text.`)
      if (question.options.length < 2) throw new Error(`Question ${number} needs at least 2 answer options.`)
      if (question.correctIndex < 0 || question.correctIndex >= question.options.length) {
        throw new Error(`Question ${number} needs a correct answer selected.`)
      }
    })
  }
  return normalized
}

function insertQuestions(quizId, questions) {
  const questionStmt = db.prepare(`
    INSERT INTO questions(quiz_id, position, text, image, base_points, time_limit, correct_option_id, is_bonus, bonus_multiplier)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `)
  const optionStmt = db.prepare('INSERT INTO options(question_id, position, text) VALUES (?, ?, ?)')
  const correctStmt = db.prepare('UPDATE questions SET correct_option_id = ? WHERE id = ?')

  for (const question of questions) {
    const info = questionStmt.run(
      quizId,
      question.position,
      question.text,
      question.image,
      question.basePoints,
      question.timeLimit,
      question.bonus ? 1 : 0,
      question.bonusMultiplier,
    )
    const questionId = Number(info.lastInsertRowid)
    const optionIds = question.options.map((text, index) => {
      const optionInfo = optionStmt.run(questionId, index + 1, text)
      return Number(optionInfo.lastInsertRowid)
    })
    if (question.correctIndex >= 0 && optionIds[question.correctIndex]) {
      correctStmt.run(optionIds[question.correctIndex], questionId)
    }
  }
}

export function createQuiz(payload, { publish = false } = {}) {
  const data = validateQuizPayload(payload, { requireComplete: publish })
  const createdAt = Date.now()
  const ownerKey = newOwnerKey()

  return withTransaction(() => {
    const accessCode = uniqueAccessCode()
    const info = db.prepare(`
      INSERT INTO quizzes(
        title, description, category, cover_image, instructions, access_code, owner_key,
        status, phase, registration_open, timer_enabled, total_quiz_duration,
        question_duration, auto_progression, result_display_duration,
        mode, round_count, anti_cheat_enabled, current_round,
        question_count, theme_primary, theme_secondary, theme_background, theme_font,
        sound_enabled, music_enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'registration', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      data.title,
      data.description,
      data.category,
      data.coverImage,
      data.instructions,
      accessCode,
      ownerKey,
      publish ? 'published' : 'draft',
      publish ? 1 : 0,
      data.settings.timerEnabled ? 1 : 0,
      data.settings.totalQuizDuration,
      data.settings.questionDuration,
      data.settings.autoProgression ? 1 : 0,
      data.settings.resultDisplayDuration,
      data.mode,
      data.roundCount,
      data.antiCheatEnabled ? 1 : 0,
      0,
      data.questionCount,
      data.theme.primary,
      data.theme.secondary,
      data.theme.background,
      data.theme.font,
      data.audio.soundEnabled ? 1 : 0,
      data.audio.musicEnabled ? 1 : 0,
      createdAt,
      createdAt,
    )
    const quizId = Number(info.lastInsertRowid)
    insertQuestions(quizId, data.questions)
    return { ...serializeQuiz(getQuizRow(quizId), { includeQuestions: true }), ownerKey }
  })
}

export function updateQuiz(id, payload, { publish = false } = {}) {
  const row = getQuizRow(id)
  if (!row) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  if (['active', 'paused', 'completed'].includes(row.status)) {
    throw Object.assign(new Error('This quiz has already started and cannot be edited.'), { status: 409 })
  }
  const data = validateQuizPayload(payload, { requireComplete: publish })

  return withTransaction(() => {
    db.prepare(`
      UPDATE quizzes SET
        title = ?, description = ?, category = ?, cover_image = ?, instructions = ?,
        status = ?, phase = 'registration', registration_open = ?,
        timer_enabled = ?, total_quiz_duration = ?, question_duration = ?,
        auto_progression = ?, result_display_duration = ?,
        mode = ?, round_count = ?, anti_cheat_enabled = ?,
        question_count = ?, theme_primary = ?, theme_secondary = ?, theme_background = ?,
        theme_font = ?, sound_enabled = ?, music_enabled = ?, updated_at = ?
      WHERE id = ?
    `).run(
      data.title,
      data.description,
      data.category,
      data.coverImage,
      data.instructions,
      publish ? 'published' : row.status,
      publish ? 1 : row.registration_open,
      data.settings.timerEnabled ? 1 : 0,
      data.settings.totalQuizDuration,
      data.settings.questionDuration,
      data.settings.autoProgression ? 1 : 0,
      data.settings.resultDisplayDuration,
      data.mode,
      data.roundCount,
      data.antiCheatEnabled ? 1 : 0,
      data.questionCount,
      data.theme.primary,
      data.theme.secondary,
      data.theme.background,
      data.theme.font,
      data.audio.soundEnabled ? 1 : 0,
      data.audio.musicEnabled ? 1 : 0,
      Date.now(),
      id,
    )
    db.prepare('DELETE FROM questions WHERE quiz_id = ?').run(id)
    insertQuestions(id, data.questions)
    return serializeQuiz(getQuizRow(id), { includeQuestions: true })
  })
}

export function duplicateQuiz(id) {
  const source = getQuizRow(id)
  if (!source) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  const questions = getQuestions(id)
  const createdAt = Date.now()
  return withTransaction(() => {
    const accessCode = uniqueAccessCode()
    const info = db.prepare(`
      INSERT INTO quizzes(
        title, description, category, cover_image, instructions, access_code, owner_key,
        status, phase, registration_open, timer_enabled, total_quiz_duration,
        question_duration, auto_progression, result_display_duration,
        mode, round_count, anti_cheat_enabled, current_round,
        question_count, theme_primary, theme_secondary, theme_background, theme_font,
        sound_enabled, music_enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 'registration', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `${source.title} (Copy)`,
      source.description,
      source.category,
      source.cover_image,
      source.instructions,
      accessCode,
      newOwnerKey(),
      source.timer_enabled,
      source.total_quiz_duration,
      source.question_duration,
      source.auto_progression,
      source.result_display_duration,
      normalizeMode(source.mode),
      roundCountForMode(source.mode),
      normalizeMode(source.mode) === MODE_COMPETITIVE || source.anti_cheat_enabled !== 0 ? 1 : 0,
      0,
      source.question_count,
      source.theme_primary,
      source.theme_secondary,
      source.theme_background,
      source.theme_font,
      source.sound_enabled,
      source.music_enabled,
      createdAt,
      createdAt,
    )
    const newId = Number(info.lastInsertRowid)
    insertQuestions(newId, questions)
    return serializeQuiz(getQuizRow(newId), { includeQuestions: true, includeOwner: true })
  })
}

export function deleteQuiz(id) {
  const result = db.prepare('DELETE FROM quizzes WHERE id = ?').run(id)
  if (result.changes === 0) throw Object.assign(new Error('Quiz not found.'), { status: 404 })
  return { success: true }
}

/**
 * Server-side participant registration. The UNIQUE(quiz_id, name_normalized)
 * constraint is the final authority; the explicit check gives a friendly error.
 */
export function registerParticipant(code, rawName) {
  const name = String(rawName ?? '').trim()
  if (!name) throw Object.assign(new Error('Please enter your name.'), { status: 400 })
  if (name.length > 60) throw Object.assign(new Error('Name must be 60 characters or fewer.'), { status: 400 })

  return withTransaction(() => {
    const quiz = getQuizByCode(code)
    if (!quiz) throw Object.assign(new Error('No quiz found with that code.'), { status: 404 })
    if (!quiz.registration_open || ['active', 'paused', 'completed'].includes(quiz.status)) {
      throw Object.assign(new Error('Registration is currently closed for this quiz.'), { status: 409 })
    }
    const normalized = normalizeName(name)
    const duplicate = db
      .prepare('SELECT 1 FROM participants WHERE quiz_id = ? AND name_normalized = ?')
      .get(quiz.id, normalized)
    if (duplicate) {
      throw Object.assign(new Error('This name is already registered. Please enter a different name.'), { status: 409 })
    }

    const number = nextParticipantNumber()
    const participantId = formatParticipantId(number)
    const token = randomToken(24)
    try {
      db.prepare(`
        INSERT INTO participants(quiz_id, participant_id, name, name_normalized, session_token, joined_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(quiz.id, participantId, name, normalized, token, Date.now())
    } catch (error) {
      if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
        throw Object.assign(new Error('This name is already registered. Please enter a different name.'), { status: 409 })
      }
      throw error
    }
    return {
      token,
      quizTitle: quiz.title,
      participant: { id: number, participantId, name, quizId: quiz.id },
    }
  })
}

export function listQuizzes() {
  const rows = db.prepare('SELECT * FROM quizzes ORDER BY created_at DESC').all()
  return rows.map((row) => serializeQuiz(row))
}

export function createSampleQuiz(defaultBasePoints = 100) {
  const questions = Array.from({ length: QUESTION_COUNT }, (_, index) => {
    const n = index + 1
    return {
      text: `Sample question ${n}: Which number is the square of ${n}?`,
      options: [
        { text: `${n * n}` },
        { text: `${n * n + 1}` },
        { text: `${n * n - 1}` },
        { text: `${n + 2}` },
      ],
      correctIndex: 0,
      basePoints: defaultBasePoints,
      image: '',
      timeLimit: null,
    }
  })
  return createQuiz(
    {
      title: 'AST RIX Demo Championship',
      description: `A ready-to-use ${QUESTION_COUNT} question sample quiz for exploring the platform.`,
      category: 'Demo',
      instructions: 'Answer each question as quickly as you can. Questions marked BONUS award double points.',
      questionCount: QUESTION_COUNT,
      defaultBasePoints,
      questions,
    },
    { publish: true },
  )
}
