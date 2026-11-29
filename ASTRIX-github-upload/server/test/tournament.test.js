import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const testDbPath = path.join(__dirname, '..', '..', 'data', 'test-tournament.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${suffix}`, { force: true })
process.env.AST_RIX_DB_PATH = testDbPath

const { db } = await import('../db.js')
const { createQuiz, getQuizRow, registerParticipant, serializeQuiz } = await import('../models.js')
const engine = await import('../engine.js')

function quizPayload({ perRound = 3, mode = 'competitive', antiCheatEnabled = false } = {}) {
  const roundCount = mode === 'competitive' ? 4 : 1
  return {
    title: `${mode} tournament fixture`,
    mode,
    questionsPerRound: perRound,
    questionCount: perRound * roundCount,
    antiCheatEnabled,
    defaultBasePoints: 100,
    settings: {
      timerEnabled: false,
      questionDuration: 60,
      resultDisplayDuration: 5,
      autoProgression: false,
    },
    questions: Array.from({ length: perRound * roundCount }, (_, index) => ({
      text: `Question ${index + 1}`,
      options: [{ text: 'Correct' }, { text: 'Wrong' }],
      correctIndex: 0,
      basePoints: 100,
      image: '',
      timeLimit: null,
      bonus: false,
    })),
  }
}

function createTournament({ perRound = 3, players = 5, antiCheatEnabled = false } = {}) {
  const quiz = createQuiz(quizPayload({ perRound, antiCheatEnabled }), { publish: true })
  const registrations = Array.from({ length: players }, (_, index) => {
    const result = registerParticipant(quiz.accessCode, `P${String(index + 1).padStart(2, '0')}`)
    return { ...result.participant, token: result.token }
  })
  return { quiz, registrations }
}

function activePeople(quizId) {
  return db
    .prepare('SELECT id, participant_id, name, session_token FROM participants WHERE quiz_id = ? AND kicked_at IS NULL AND active = 1 ORDER BY id')
    .all(quizId)
}

function activeNames(quizId) {
  return activePeople(quizId).map((person) => person.name)
}

function eliminatedNames(quizId) {
  return db
    .prepare('SELECT name FROM participants WHERE quiz_id = ? AND kicked_at IS NULL AND active = 0 ORDER BY id')
    .all(quizId)
    .map((person) => person.name)
}

function submitCurrentQuestion(quizId, people) {
  const row = getQuizRow(quizId)
  const active = people.filter((person) =>
    db.prepare('SELECT active FROM participants WHERE id = ?').get(person.id)?.active === 1)
  for (const person of active) {
    const assigned = db
      .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = ?')
      .get(quizId, person.id, row.current_question)
    const question = db.prepare('SELECT * FROM questions WHERE id = ?').get(assigned.question_id)
    engine.submitAnswer(quizId, person.token, question.correct_option_id)
  }
  assert.equal(getQuizRow(quizId).phase, 'result', 'every question closes after all active players answer')
}

/** Forces a known ranking for the round that just closed, independent of speed points. */
function setRoundRanking(quizId, ranking, cumulativeOverride = {}) {
  const byName = new Map(db.prepare('SELECT id, name FROM participants WHERE quiz_id = ?').all(quizId)
    .map((person) => [person.name, person.id]))
  ranking.forEach((name, index) => {
    const id = byName.get(name)
    assert.ok(id, `fixture participant ${name} exists`)
    const total = cumulativeOverride[name] ?? (ranking.length - index) * 1000
    db.prepare('UPDATE participants SET round_score = ?, total_score = ? WHERE id = ?')
      .run(10000 - index * 100, total, id)
  })
}

function playRound(quiz, people, ranking, cumulativeOverride = {}) {
  const perRound = Number(getQuizRow(quiz.id).question_count)
  for (let offset = 0; offset < perRound; offset += 1) {
    assert.equal(getQuizRow(quiz.id).phase, 'question')
    submitCurrentQuestion(quiz.id, people)
    if (offset < perRound - 1) engine.advanceQuestion(quiz.id, quiz.ownerKey)
  }
  setRoundRanking(quiz.id, ranking, cumulativeOverride)
  return engine.advanceQuestion(quiz.id, quiz.ownerKey)
}

test('competitive mode forces punishment and requires exactly four complete question sets', () => {
  const quiz = createQuiz(quizPayload({ perRound: 3 }), { publish: true })
  const serialized = serializeQuiz(getQuizRow(quiz.id))
  assert.equal(serialized.mode, 'competitive')
  assert.equal(serialized.roundCount, 4)
  assert.equal(serialized.questionsPerRound, 3)
  assert.equal(serialized.requiredQuestionCount, 12)
  assert.equal(serialized.questionCount, 12)
  assert.equal(serialized.antiCheatEnabled, true, 'anti-cheat is forced even when the payload disables it')
  assert.equal(getQuizRow(quiz.id).anti_cheat_enabled, 1)

  assert.throws(
    () => createQuiz({ ...quizPayload({ perRound: 3 }), questions: quizPayload().questions.slice(0, 11) }, { publish: true }),
    /exactly 12 questions/,
  )

  registerParticipant(quiz.accessCode, 'A')
  registerParticipant(quiz.accessCode, 'B')
  engine.startQuiz(quiz.id, quiz.ownerKey)
  const token = db.prepare('SELECT session_token FROM participants WHERE quiz_id = ? LIMIT 1').get(quiz.id).session_token
  const violation = engine.recordViolation(quiz.id, token, 'tab_switch', 'Left the tab')
  assert.equal(violation.recorded, true)
  assert.equal(violation.penaltyPoints, 100)
  assert.equal(engine.buildHostState(getQuizRow(quiz.id)).violations.length, 1)
})

test('casual quizzes can disable punishment entirely', () => {
  const quiz = createQuiz(quizPayload({ mode: 'casual', antiCheatEnabled: false }), { publish: true })
  assert.equal(serializeQuiz(getQuizRow(quiz.id)).antiCheatEnabled, false)
  const person = registerParticipant(quiz.accessCode, 'Relaxed')
  engine.startQuiz(quiz.id, quiz.ownerKey)

  const violation = engine.recordViolation(quiz.id, person.token, 'tab_switch', 'Left the tab')
  assert.equal(violation.recorded, false)
  assert.equal(violation.reason, 'disabled')
  assert.equal(engine.buildHostState(getQuizRow(quiz.id)).violations.length, 0)

  const state = engine.buildParticipantState(getQuizRow(quiz.id), person.token)
  assert.equal(state.quiz.antiCheatEnabled, false)
  const assigned = db
    .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = 0')
    .get(quiz.id, person.participant.id)
  engine.submitAnswer(quiz.id, person.token, db.prepare('SELECT correct_option_id FROM questions WHERE id = ?').get(assigned.question_id).correct_option_id)
  const answer = db.prepare('SELECT earned_points FROM answers WHERE participant_id = ?').get(person.participant.id)
  assert.equal(answer.earned_points, 100, 'no penalty is applied when punishment is off')
})

test('competitive rounds use fresh question blocks and qualification uses this round only', () => {
  const { quiz, registrations } = createTournament({ players: 5 })
  engine.startQuiz(quiz.id, quiz.ownerKey)

  const firstBlock = db
    .prepare('SELECT DISTINCT question_id FROM participant_question_orders WHERE quiz_id = ? AND round_index BETWEEN 0 AND 2')
    .all(quiz.id).map((row) => row.question_id)
  const secondBlock = db
    .prepare('SELECT DISTINCT question_id FROM participant_question_orders WHERE quiz_id = ? AND round_index BETWEEN 3 AND 5')
    .all(quiz.id).map((row) => row.question_id)
  assert.equal(firstBlock.length, 3)
  assert.equal(secondBlock.length, 3)
  assert.equal(firstBlock.filter((id) => secondBlock.includes(id)).length, 0, 'each round has a fresh set')

  // The last player by round score had the largest cumulative total, proving
  // that qualification ignores earlier rounds.
  const names = registrations.map((person) => person.name)
  const roundOrder = ['P01', 'P02', 'P03', 'P04', 'P05']
  playRound(quiz, registrations, roundOrder, { P05: 999999 })
  assert.deepEqual(activeNames(quiz.id), ['P01', 'P02', 'P03', 'P04'])
  assert.deepEqual(eliminatedNames(quiz.id), ['P05'])
  assert.equal(db.prepare("SELECT qualified_from_round FROM participants WHERE quiz_id = ? AND name = 'P01'").get(quiz.id).qualified_from_round, 1)
})

test('40 or fewer players narrow to 4 then 2 and finish after round 3', () => {
  const { quiz, registrations } = createTournament({ players: 5 })
  engine.startQuiz(quiz.id, quiz.ownerKey)

  playRound(quiz, registrations, ['P01', 'P02', 'P03', 'P04', 'P05'])
  assert.equal(activeNames(quiz.id).length, 4, 'round 1 keeps the top 4')

  playRound(quiz, registrations, ['P04', 'P03', 'P02', 'P01'])
  assert.deepEqual(activeNames(quiz.id), ['P03', 'P04'], 'round 2 keeps the top 2')

  const finalState = playRound(quiz, registrations, ['P03', 'P04'])
  assert.equal(finalState.quiz.status, 'completed')
  assert.equal(getQuizRow(quiz.id).current_question, 8, 'the unused fourth question set is never played')
  const final = finalState.final
  assert.equal(final.mode, 'competitive')
  assert.equal(final.roundsPlayed, 3)
  assert.equal(final.winner.name, 'P03', 'the winner is the highest scorer in the final round')
  assert.equal(final.totalQuestions, 12)
  assert.equal(final.winner.questionScores.length, 9)
  assert.ok(final.participants.every((person) => person.questionScores.length <= 9))
  assert.equal(final.participants.find((person) => person.name === 'P03').outcome, 'winner')
  assert.equal(final.participants.find((person) => person.name === 'P01').outcome, 'eliminated')
})

test('more than 40 players use top 10%, top 4, top 2, then a four-round final', () => {
  const { quiz, registrations } = createTournament({ players: 41 })
  engine.startQuiz(quiz.id, quiz.ownerKey)
  const state = engine.buildHostState(getQuizRow(quiz.id))
  assert.equal(state.quiz.initialParticipantCount, 41)

  const firstRoundOrder = registrations.map((person) => person.name).reverse()
  playRound(quiz, registrations, firstRoundOrder)
  assert.equal(activeNames(quiz.id).length, 5, '10% of 41 is rounded up to 5')

  playRound(quiz, registrations, [...activeNames(quiz.id)].reverse())
  assert.equal(activeNames(quiz.id).length, 4)

  playRound(quiz, registrations, [...activeNames(quiz.id)].reverse())
  assert.equal(activeNames(quiz.id).length, 2)

  const semifinalists = activeNames(quiz.id)
  const finalState = playRound(quiz, registrations, [semifinalists[1], semifinalists[0]])
  assert.equal(finalState.quiz.status, 'completed')
  assert.equal(finalState.final.roundsPlayed, 4)
  assert.equal(finalState.final.winner.name, semifinalists[1])
  assert.equal(finalState.final.winner.roundReached, 4)
  assert.equal(finalState.final.winner.questionScores.length, 12)
  assert.ok(finalState.final.participants.every((person) => person.questionScores.length <= 12))
})
