import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const testDbPath = path.join(__dirname, '..', '..', 'data', 'test-proctoring.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${suffix}`, { force: true })
process.env.AST_RIX_DB_PATH = testDbPath

const { db } = await import('../db.js')
const { createQuiz, getQuizRow, registerParticipant } = await import('../models.js')
const engine = await import('../engine.js')

function quizPayload() {
  return {
    title: 'Proctoring Test Quiz',
    questionCount: 3,
    defaultBasePoints: 100,
    settings: {
      timerEnabled: false,
      questionDuration: 60,
      resultDisplayDuration: 5,
      autoProgression: false,
    },
    questions: Array.from({ length: 3 }, (_, index) => ({
      text: `Question ${index + 1}`,
      options: [{ text: 'Correct' }, { text: 'Wrong' }],
      correctIndex: 0,
      basePoints: 100,
      image: '',
      timeLimit: null,
    })),
  }
}

function optionsForRound(quizId, token, round) {
  const participant = db
    .prepare('SELECT * FROM participants WHERE quiz_id = ? AND session_token = ?')
    .get(quizId, token)
  const assigned = db
    .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = ?')
    .get(quizId, participant.id, round)
  const question = assigned
    ? db.prepare('SELECT * FROM questions WHERE id = ?').get(assigned.question_id)
    : db.prepare('SELECT * FROM questions WHERE quiz_id = ? AND position = ?').get(quizId, round + 1)
  const options = db.prepare('SELECT id, text FROM options WHERE question_id = ? ORDER BY position').all(question.id)
  return {
    question,
    correctId: question.correct_option_id,
    wrongId: options.find((option) => option.id !== question.correct_option_id).id,
  }
}

function scoreOf(participantId) {
  return db.prepare('SELECT total_score FROM participants WHERE id = ?').get(participantId).total_score
}

test('leaving a live question penalizes the player, bars the next question, and flags them for the organizer', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  const aliceReg = registerParticipant(quiz.accessCode, 'Alice')
  const bobReg = registerParticipant(quiz.accessCode, 'Bob')
  const alice = aliceReg.participant
  const bob = bobReg.participant

  engine.startQuiz(quiz.id, quiz.ownerKey)

  const roundZeroA = optionsForRound(quiz.id, aliceReg.token, 0)
  const roundZeroB = optionsForRound(quiz.id, bobReg.token, 0)
  assert.equal(scoreOf(alice.id), 0)

  // Player leaves the quiz tab during question 1.
  const report = engine.recordViolation(quiz.id, aliceReg.token, 'tab_switch', 'Opened another browser tab')
  assert.equal(report.recorded, true)
  assert.equal(report.penaltyPoints, 100)
  assert.equal(report.barredRound, 1)
  assert.equal(scoreOf(alice.id), 0, 'score cannot go below zero')

  // The host flag carries identity, mistake and punishment.
  const hostState = engine.buildHostState(getQuizRow(quiz.id))
  assert.equal(hostState.violations.length, 1)
  const flag = hostState.violations[0]
  assert.equal(flag.name, 'Alice')
  assert.equal(flag.participantId, alice.participantId)
  assert.match(flag.mistake, /tab/i)
  assert.equal(flag.detail, 'Opened another browser tab')
  assert.match(flag.punishment, /100 points/)
  assert.match(flag.punishment, /question 2/)
  const hostAlice = hostState.participants.find((person) => person.participantId === alice.participantId)
  assert.equal(hostAlice.violationCount, 1)
  assert.equal(hostAlice.penaltyPoints, 100)

  // A repeat offence in the same question is logged but not punished twice.
  const repeat = engine.recordViolation(quiz.id, aliceReg.token, 'window_blur', 'Switched to another app')
  assert.equal(repeat.recorded, true)
  assert.equal(repeat.penaltyPoints, 0)
  assert.equal(engine.buildHostState(getQuizRow(quiz.id)).violations.length, 2)

  // The current question can still be answered; the ban starts next round.
  const currentState = engine.buildParticipantState(getQuizRow(quiz.id), aliceReg.token)
  assert.equal(currentState.ban, null)
  assert.ok(currentState.question)
  engine.submitAnswer(quiz.id, aliceReg.token, roundZeroA.correctId)
  engine.submitAnswer(quiz.id, bobReg.token, roundZeroB.correctId)
  assert.equal(getQuizRow(quiz.id).phase, 'result')
  const roundZeroState = engine.buildHostState(getQuizRow(quiz.id))
  const aliceResult = roundZeroState.resultVariants
    .flatMap((payload) => payload.entries)
    .find((entry) => entry.participantId === alice.participantId)
  assert.equal(aliceResult.grossPoints, 100)
  assert.equal(aliceResult.penaltyPoints, 100)
  assert.equal(aliceResult.earnedPoints, 0, 'the full mark for that question is forfeited')

  // Question 2: the offender is barred and cannot answer.
  engine.advanceQuestion(quiz.id, quiz.ownerKey)
  assert.equal(getQuizRow(quiz.id).current_question, 1)
  const barredState = engine.buildParticipantState(getQuizRow(quiz.id), aliceReg.token)
  assert.ok(barredState.ban)
  assert.equal(barredState.question, null)
  assert.match(barredState.ban.punishment, /100 points/)
  assert.throws(
    () => engine.submitAnswer(quiz.id, aliceReg.token, 1),
    /barred from this question/i,
  )

  // The ban does not deadlock the reveal: other players can still finish.
  const roundOneB = optionsForRound(quiz.id, bobReg.token, 1)
  engine.submitAnswer(quiz.id, bobReg.token, roundOneB.correctId)
  assert.equal(getQuizRow(quiz.id).phase, 'result')
  const flaggedHost = engine.buildHostState(getQuizRow(quiz.id))
  assert.ok(flaggedHost.participants.find((person) => person.participantId === alice.participantId).barredCurrent)

  // Organizer can kick a participant. Their flag history remains visible, but
  // they lose access and are excluded from the final leaderboard.
  engine.advanceQuestion(quiz.id, quiz.ownerKey)
  engine.kickParticipant(quiz.id, quiz.ownerKey, alice.participantId)
  const kickedState = engine.buildParticipantState(getQuizRow(quiz.id), aliceReg.token)
  assert.equal(kickedState.phase, 'kicked')
  assert.match(kickedState.error, /removed from this quiz/i)
  assert.throws(
    () => engine.submitAnswer(quiz.id, aliceReg.token, 1),
    /removed from this quiz/i,
  )
  const afterKick = engine.buildHostState(getQuizRow(quiz.id))
  assert.ok(afterKick.participants.find((person) => person.participantId === alice.participantId).kicked)
  assert.equal(afterKick.violations[0].name, 'Alice', 'kicked participant keeps their proctoring flag')
  engine.endQuiz(quiz.id, quiz.ownerKey)
  const final = engine.getFinalResult(quiz.id)
  assert.equal(final.participants.length, 1)
  assert.equal(final.participants[0].name, 'Bob')
})
