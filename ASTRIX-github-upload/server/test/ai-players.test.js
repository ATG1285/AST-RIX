import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const testDbPath = path.join(__dirname, '..', '..', 'data', 'test-ai-players.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${suffix}`, { force: true })
process.env.AST_RIX_DB_PATH = testDbPath

const { db } = await import('../db.js')
const { createQuiz, registerParticipant } = await import('../models.js')
const engine = await import('../engine.js')

function quizPayload({ mode = 'casual', perRound = 3 } = {}) {
  const roundCount = mode === 'competitive' ? 4 : 1
  return {
    title: `${mode} AI fixture`,
    mode,
    questionsPerRound: perRound,
    questionCount: perRound * roundCount,
    antiCheatEnabled: false,
    defaultBasePoints: 100,
    settings: {
      timerEnabled: false,
      questionDuration: 60,
      resultDisplayDuration: 5,
      autoProgression: false,
    },
    questions: Array.from({ length: perRound * roundCount }, (_, index) => ({
      text: `Question ${index + 1}`,
      options: [{ text: 'Correct' }, { text: 'Wrong A' }, { text: 'Wrong B' }],
      correctIndex: 0,
      basePoints: 100,
      image: '',
      timeLimit: null,
      bonus: false,
    })),
  }
}

function botRows(quizId) {
  return db.prepare('SELECT * FROM participants WHERE quiz_id = ? AND is_ai = 1 ORDER BY id').all(quizId)
}

test('host can add and remove AI players only before kickoff', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  registerParticipant(quiz.accessCode, 'AI Player 1')

  assert.throws(
    () => engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 0, accuracy: 70 }),
    /between 1 and 20/,
  )
  assert.throws(
    () => engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 2, accuracy: 101 }),
    /between 0 and 100/,
  )

  const state = engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 3, accuracy: 70 })
  const people = state.participants
  assert.equal(people.length, 4)
  assert.deepEqual(
    people.filter((person) => person.isAI).map((person) => person.name),
    ['AI Player 2', 'AI Player 3', 'AI Player 4'],
    'bot names avoid a human registration with the same name',
  )
  assert.ok(people.filter((person) => person.isAI).every((person) => person.aiAccuracy === 70))
  assert.equal(people.find((person) => !person.isAI).aiAccuracy, null)

  engine.removeAIPlayer(quiz.id, quiz.ownerKey, botRows(quiz.id)[0].participant_id)
  assert.equal(botRows(quiz.id).length, 2)

  engine.removeAIPlayers(quiz.id, quiz.ownerKey)
  assert.equal(botRows(quiz.id).length, 0)

  engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 1, accuracy: 95 })
  engine.startQuiz(quiz.id, quiz.ownerKey)
  assert.throws(
    () => engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 1, accuracy: 95 }),
    /only be added before/,
  )
  assert.throws(
    () => engine.removeAIPlayers(quiz.id, quiz.ownerKey),
    /only be removed before/,
  )
})

test('AI players answer through the normal scoring path at their configured accuracy', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  const human = registerParticipant(quiz.accessCode, 'Human')
  engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 2, accuracy: 100 })
  engine.startQuiz(quiz.id, quiz.ownerKey)

  assert.equal(engine.buildHostState(db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id)).answeredCount, 0)
  assert.equal(engine.runAIAnswers(quiz.id, true), 2)

  const bots = botRows(quiz.id)
  assert.equal(bots.length, 2)
  assert.ok(bots.every((bot) => Number(bot.ai_accuracy) === 100))
  const answers = db
    .prepare('SELECT a.* FROM answers a JOIN participants p ON p.id = a.participant_id WHERE p.quiz_id = ? AND p.is_ai = 1')
    .all(quiz.id)
  assert.equal(answers.length, 2)
  assert.ok(answers.every((answer) => answer.is_correct === 1))

  const live = engine.buildHostState(db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id))
  assert.equal(live.answeredCount, 2)
  assert.equal(live.waitingCount, 1)

  const assigned = db
    .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = 0')
    .get(quiz.id, human.participant.id)
  const correctOption = db.prepare('SELECT correct_option_id FROM questions WHERE id = ?').get(assigned.question_id)
  engine.submitAnswer(quiz.id, human.token, correctOption.correct_option_id)
  engine.endQuiz(quiz.id, quiz.ownerKey)

  const final = engine.getFinalResult(quiz.id)
  const botResult = final.participants.find((person) => person.isAI)
  assert.ok(botResult, 'final results identify AI players')
  assert.equal(botResult.aiAccuracy, 100)
  assert.equal(botResult.correct, 1)
})

test('zero-accuracy AI players still submit a wrong available option', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  registerParticipant(quiz.accessCode, 'Human')
  engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 1, accuracy: 0 })
  const random = Math.random
  Math.random = () => 0.99
  try {
    engine.startQuiz(quiz.id, quiz.ownerKey)
    engine.runAIAnswers(quiz.id, true)
  } finally {
    Math.random = random
  }

  const answer = db
    .prepare('SELECT a.* FROM answers a JOIN participants p ON p.id = a.participant_id WHERE p.quiz_id = ? AND p.is_ai = 1')
    .get(quiz.id)
  assert.ok(answer)
  assert.equal(answer.is_correct, 0)
  assert.notEqual(answer.selected_text, 'Correct')
})

test('AI players count toward tournament initialization and question orders', () => {
  const quiz = createQuiz(quizPayload({ mode: 'competitive', perRound: 3 }), { publish: true })
  registerParticipant(quiz.accessCode, 'P1')
  registerParticipant(quiz.accessCode, 'P2')
  engine.addAIPlayers(quiz.id, quiz.ownerKey, { count: 3, accuracy: 45 })
  engine.startQuiz(quiz.id, quiz.ownerKey)

  const row = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id)
  assert.equal(row.initial_participant_count, 5)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ?').get(quiz.id).count, 5)
  const orders = db.prepare(`
    SELECT o.participant_id, COUNT(*) AS count
    FROM participant_question_orders o
    WHERE o.quiz_id = ?
    GROUP BY o.participant_id
  `).all(quiz.id)
  assert.equal(orders.length, 5)
  assert.ok(orders.every((entry) => entry.count === 12))
  assert.equal(engine.buildHostState(row).quiz.initialParticipantCount, 5)
})
