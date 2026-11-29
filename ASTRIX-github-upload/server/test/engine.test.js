import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const testDbPath = path.join(__dirname, '..', '..', 'data', 'test-engine.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${suffix}`, { force: true })
process.env.AST_RIX_DB_PATH = testDbPath

const { db } = await import('../db.js')
const { createQuiz, registerParticipant } = await import('../models.js')
const engine = await import('../engine.js')

function quizPayload() {
  return {
    title: 'Engine Test Quiz',
    description: 'Integration test',
    defaultBasePoints: 100,
    settings: {
      timerEnabled: true,
      questionDuration: 60,
      resultDisplayDuration: 5,
      autoProgression: false,
    },
    questions: Array.from({ length: 20 }, (_, index) => ({
      text: `Question ${index + 1}`,
      options: [{ text: 'Correct' }, { text: 'Wrong' }],
      correctIndex: 0,
      basePoints: 100,
      image: '',
      timeLimit: null,
    })),
  }
}

function answerRow(participantId, position, quizId) {
  const assigned = db
    .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = ?')
    .get(quizId, participantId, position - 1)
  const questionId = assigned
    ? assigned.question_id
    : db.prepare('SELECT id FROM questions WHERE quiz_id = ? AND position = ?').get(quizId, position).id
  return db.prepare('SELECT * FROM answers WHERE participant_id = ? AND question_id = ?').get(participantId, questionId)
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
    options,
    correctId: question.correct_option_id,
    wrongId: options.find((option) => option.id !== question.correct_option_id).id,
  }
}

function resultPayloads(quizId) {
  return db.prepare('SELECT payload FROM question_results WHERE quiz_id = ?').all(quizId)
    .map((row) => JSON.parse(row.payload))
}

await test('full competition lifecycle: registration, scoring, reveal, and ranking', async (t) => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  assert.equal(quiz.questions.length, 20)
  assert.equal(quiz.questionCount, 20)

  await t.test('duplicate names are rejected case-insensitively and IDs are generated', () => {
    const arun = registerParticipant(quiz.accessCode, 'Arun')
    assert.equal(arun.participant.participantId, 'AST-0001')
    assert.equal(registerParticipant(quiz.accessCode, 'Karthik').participant.participantId, 'AST-0002')
    assert.equal(registerParticipant(quiz.accessCode, ' Rahul ').participant.participantId, 'AST-0003')
    assert.equal(registerParticipant(quiz.accessCode, 'Vijay').participant.participantId, 'AST-0004')

    for (const variant of ['arun', 'ARUN', '  Arun  ', 'aRuN']) {
      assert.throws(
        () => registerParticipant(quiz.accessCode, variant),
        /This name is already registered\. Please enter a different name\./,
      )
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM participants WHERE quiz_id = ?').get(quiz.id).count, 4)
  })

  const registrations = db.prepare('SELECT * FROM participants WHERE quiz_id = ? ORDER BY participant_id').all(quiz.id)
  const [arun, karthik, rahul, vijay] = registrations
  const ownerKey = quiz.ownerKey

  await t.test('question state hides the correct answer while active', () => {
    engine.startQuiz(quiz.id, ownerKey)
    const state = engine.buildParticipantState(db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id), arun.session_token)
    assert.ok(state.question, 'a question is assigned for the first round')
    assert.equal(state.question.correctOptionId, undefined)
    assert.equal(state.result, null)
    assert.equal(state.myAnswer, null)
  })

  await t.test('answer order, incorrect answers, and automatic all-answered reveal', () => {
    const first = optionsForRound(quiz.id, arun.session_token, 0)
    const second = optionsForRound(quiz.id, karthik.session_token, 0)
    const third = optionsForRound(quiz.id, rahul.session_token, 0)
    const fourth = optionsForRound(quiz.id, vijay.session_token, 0)
    engine.submitAnswer(quiz.id, arun.session_token, first.correctId)
    assert.throws(() => engine.submitAnswer(quiz.id, arun.session_token, first.correctId), /already submitted/)
    engine.submitAnswer(quiz.id, karthik.session_token, second.correctId)
    engine.submitAnswer(quiz.id, rahul.session_token, third.wrongId)
    engine.submitAnswer(quiz.id, vijay.session_token, fourth.correctId)

    assert.deepEqual(
      [arun, karthik, rahul, vijay].map((person) => {
        const row = answerRow(person.id, 1, quiz.id)
        return { order: row.answer_order, points: row.earned_points }
      }),
      [
        { order: 1, points: 100 },
        { order: 2, points: 90 },
        { order: null, points: 0 },
        { order: 3, points: 80 },
      ],
    )

    const payloads = resultPayloads(quiz.id)
    assert.equal(payloads.length, 4, 'one result payload per question variant')
    assert.ok(payloads.every((payload) => payload.reason === 'all_answered'))
    const entries = payloads.flatMap((payload) => payload.entries)
    assert.equal(entries.length, 4)
    assert.equal(entries.filter((entry) => entry.status === 'correct').length, 3)
    assert.equal(entries.filter((entry) => entry.status === 'incorrect').length, 1)
    assert.equal(entries.filter((entry) => entry.status === 'unanswered').length, 0)
    assert.equal(entries.find((entry) => entry.name === 'Rahul').answerOrder, null)
    assert.equal(entries.find((entry) => entry.name === 'Arun').earnedPoints, 100)
  })

  await t.test('late submissions are rejected after the reveal', () => {
    const { correctId } = optionsForRound(quiz.id, arun.session_token, 0)
    assert.throws(() => engine.submitAnswer(quiz.id, arun.session_token, correctId), /not being accepted/)
    const row = db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id)
    assert.equal(row.phase, 'result')
  })

  await t.test('fifth question doubles points exactly once', () => {
    engine.advanceQuestion(quiz.id, ownerKey)
    db.prepare("UPDATE quizzes SET current_question = 4, phase = 'question', question_deadline = NULL, next_due_at = NULL WHERE id = ?").run(quiz.id)
    for (const participant of [arun, karthik, rahul, vijay]) {
      const { correctId } = optionsForRound(quiz.id, participant.session_token, 4)
      engine.submitAnswer(quiz.id, participant.session_token, correctId)
    }
    const points = [arun, karthik, rahul, vijay].map((participant) => answerRow(participant.id, 5, quiz.id).earned_points)
    assert.deepEqual(points, [200, 180, 160, 140])
    const bonusQuestionId = optionsForRound(quiz.id, arun.session_token, 4).question.id
    const payload = JSON.parse(db.prepare('SELECT payload FROM question_results WHERE quiz_id = ? AND round_index = ? AND question_id = ?').get(quiz.id, 4, bonusQuestionId).payload)
    assert.equal(payload.special, true)
    assert.equal(payload.specialMultiplier, 2)
  })

  await t.test('timer expiry closes the question and marks non-responders unanswered', () => {
    engine.advanceQuestion(quiz.id, ownerKey)
    const beforeCount = resultPayloads(quiz.id).length
    const { correctId, question } = optionsForRound(quiz.id, arun.session_token, 5)
    engine.submitAnswer(quiz.id, arun.session_token, correctId)
    db.prepare('UPDATE quizzes SET question_deadline = ? WHERE id = ?').run(Date.now() - 10, quiz.id)
    // The watchdog is internal; closeQuestion is the same code path it invokes.
    engine.closeQuestion(quiz.id, 'timer')
    const payload = JSON.parse(db.prepare('SELECT payload FROM question_results WHERE quiz_id = ? AND round_index = ? AND question_id = ?').get(quiz.id, 5, question.id).payload)
    assert.equal(payload.reason, 'timer')
    const created = resultPayloads(quiz.id).slice(beforeCount)
    const entries = created.flatMap((item) => item.entries)
    assert.equal(entries.filter((entry) => entry.status === 'unanswered').length, 3)
    assert.equal(entries.find((entry) => entry.name === 'Karthik').status, 'unanswered')
  })

  await t.test('final leaderboard ranks by score then completion time', () => {
    const final = engine.endQuiz(quiz.id, ownerKey)
    assert.equal(final.participants.length, 4)
    assert.equal(final.podium.length, 3)
    assert.equal(final.others.length, 1)
    assert.equal(final.participants[0].name, 'Arun')
    for (const participant of final.participants) {
      assert.equal(participant.questionScores.length, 20)
      assert.equal(participant.correct + participant.incorrect + participant.unanswered, 20)
    }
    assert.equal(db.prepare("SELECT status FROM quizzes WHERE id = ?").get(quiz.id).status, 'completed')
  })
})

await test('minimum multiplier stays at 10% for 11th onwards', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  const people = Array.from({ length: 12 }, (_, index) => registerParticipant(quiz.accessCode, `P${index + 1}`))
  engine.startQuiz(quiz.id, quiz.ownerKey)
  for (const person of people) {
    const { correctId } = optionsForRound(quiz.id, person.token, 0)
    engine.submitAnswer(quiz.id, person.token, correctId)
  }
  const points = people.map((person) => answerRow(person.participant.id, 1, quiz.id).earned_points)
  assert.deepEqual(points, [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 10, 10])
})

await test('tiebreaker uses fastest completion time', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  const a = registerParticipant(quiz.accessCode, 'Slow')
  const b = registerParticipant(quiz.accessCode, 'Fast')
  engine.startQuiz(quiz.id, quiz.ownerKey)
  engine.submitAnswer(quiz.id, a.token, optionsForRound(quiz.id, a.token, 0).correctId)
  engine.submitAnswer(quiz.id, b.token, optionsForRound(quiz.id, b.token, 0).correctId)
  // Give both an identical score, then make Fast finish earlier.
  db.prepare('UPDATE answers SET earned_points = 90 WHERE quiz_id = ?').run(quiz.id)
  db.prepare('UPDATE participants SET total_score = 90 WHERE quiz_id = ?').run(quiz.id)
  db.prepare('UPDATE answers SET submitted_at = ? WHERE participant_id = ?').run(Date.now() - 5000, b.participant.id)
  const final = engine.endQuiz(quiz.id, quiz.ownerKey)
  assert.equal(final.participants[0].name, 'Fast')
  assert.equal(final.participants[0].totalScore, final.participants[1].totalScore)
})

function shortQuizPayload() {
  const base = quizPayload()
  return {
    ...base,
    questionCount: 3,
    questions: base.questions.slice(0, 3).map((question, index) => ({
      ...question,
      text: `Short question ${index + 1}`,
      // Only the 3rd question is a bonus, with a creator-chosen x3 multiplier.
      bonus: index === 2,
      bonusMultiplier: 3,
    })),
    theme: {
      primary: '#22c55e',
      secondary: '#86efac',
      background: '#062018',
      font: 'Rounded',
    },
    audio: { soundEnabled: false, musicEnabled: true },
  }
}

await test('variable question count, per-question bonus and theme/audio are serialized', () => {
  const quiz = createQuiz(shortQuizPayload(), { publish: true })
  assert.equal(quiz.questionCount, 3)
  assert.equal(quiz.questions.length, 3)
  assert.equal(quiz.configuredQuestionCount, 3)
  assert.deepEqual(quiz.bonusQuestions, [3])
  assert.equal(quiz.theme.primary, '#22c55e')
  assert.equal(quiz.theme.font, 'Rounded')
  assert.equal(quiz.audio.soundEnabled, false)
  assert.equal(quiz.audio.musicEnabled, true)

  const person = registerParticipant(quiz.accessCode, 'ThemeTester')
  engine.startQuiz(quiz.id, quiz.ownerKey)
  const state = engine.buildParticipantState(
    db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id),
    person.token,
  )
  assert.equal(state.quiz.totalQuestions, 3)
  assert.deepEqual(state.quiz.bonusQuestions, [3])
  assert.equal(state.quiz.theme.primary, '#22c55e')
  assert.equal(state.quiz.theme.font, 'Rounded')
  assert.equal(state.quiz.audio.soundEnabled, false)
  assert.ok(state.question.text.startsWith('Short question'))
  assert.equal(state.question.bonus, false)

  // Jump to the bonus slot to verify the creator-chosen multiplier. With a
  // single bonus question it must stay in its original slot.
  db.prepare("UPDATE quizzes SET current_question = 2, phase = 'question', question_deadline = NULL WHERE id = ?").run(quiz.id)
  const bonus = optionsForRound(quiz.id, person.token, 2)
  assert.equal(bonus.question.position, 3)
  engine.submitAnswer(quiz.id, person.token, bonus.correctId)
  const earned = answerRow(person.participant.id, 3, quiz.id).earned_points
  assert.equal(earned, 300)
  const result = JSON.parse(db.prepare('SELECT payload FROM question_results WHERE quiz_id = ? AND round_index = ? AND question_id = ?')
    .get(quiz.id, 2, bonus.question.id).payload)
  assert.equal(result.bonus, true)
  assert.equal(result.bonusMultiplier, 3)
  assert.equal(result.specialMultiplier, 3)
})

await test('organizer reveal closes the question before everyone answers', () => {
  const quiz = createQuiz(shortQuizPayload(), { publish: true })
  const first = registerParticipant(quiz.accessCode, 'First')
  const second = registerParticipant(quiz.accessCode, 'Second')
  engine.startQuiz(quiz.id, quiz.ownerKey)

  const before = engine.buildParticipantState(
    db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id),
    first.token,
  )
  assert.equal(before.result, null)
  assert.equal(before.question.correctOptionId, undefined)

  engine.submitAnswer(quiz.id, first.token, optionsForRound(quiz.id, first.token, 0).correctId)
  const stillHidden = engine.buildParticipantState(
    db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id),
    second.token,
  )
  assert.equal(stillHidden.result, null)

  const hostState = engine.revealAnswer(quiz.id, quiz.ownerKey)
  assert.equal(hostState.quiz.phase, 'result')
  assert.equal(hostState.result.reason, 'host')
  const after = engine.buildParticipantState(
    db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id),
    second.token,
  )
  assert.ok(after.result)
  assert.equal(after.result.reason, 'host')
  assert.equal(after.result.unansweredCount, 1)
  assert.throws(() => engine.submitAnswer(quiz.id, second.token, optionsForRound(quiz.id, second.token, 0).correctId), /not being accepted/)
  assert.throws(() => engine.revealAnswer(quiz.id, quiz.ownerKey), /no active question|already been revealed/i)
})

await test('host sees the answer and can reveal privately to one answered player', () => {
  const quiz = createQuiz(shortQuizPayload(), { publish: true })
  const first = registerParticipant(quiz.accessCode, 'PrivateFirst')
  const second = registerParticipant(quiz.accessCode, 'PrivateSecond')
  engine.startQuiz(quiz.id, quiz.ownerKey)
  const row = () => db.prepare('SELECT * FROM quizzes WHERE id = ?').get(quiz.id)
  const firstOptions = optionsForRound(quiz.id, first.token, 0)
  const secondOptions = optionsForRound(quiz.id, second.token, 0)

  const hostBefore = engine.buildHostState(row())
  assert.ok(hostBefore.questionVariants.every((variant) => variant.correctAnswer === 'Correct'))
  assert.ok(hostBefore.questionVariants.some((variant) => variant.correctOptionId === firstOptions.correctId))

  engine.submitAnswer(quiz.id, first.token, firstOptions.correctId)
  const hiddenFirst = engine.buildParticipantState(row(), first.token)
  assert.equal(hiddenFirst.question.correctAnswer, undefined)
  assert.equal(hiddenFirst.result, null)
  assert.equal(hiddenFirst.participant.totalScore, 0, 'current-question points must stay hidden')
  const hiddenSecond = engine.buildParticipantState(row(), second.token)
  assert.equal(hiddenSecond.result, null)
  assert.equal(hiddenSecond.participant.totalScore, 0)

  assert.throws(
    () => engine.revealPlayer(quiz.id, quiz.ownerKey, second.participant.participantId),
    /has not answered/,
  )

  const host = engine.revealPlayer(quiz.id, quiz.ownerKey, first.participant.participantId)
  assert.equal(host.quiz.phase, 'question', 'private reveal must not close the question for everyone')
  const firstEntry = host.participants.find((person) => person.participantId === first.participant.participantId)
  const secondEntry = host.participants.find((person) => person.participantId === second.participant.participantId)
  assert.equal(firstEntry.revealedCurrent, true)
  assert.equal(firstEntry.currentStatus, 'correct')
  assert.equal(secondEntry.revealedCurrent, false)
  assert.equal(secondEntry.currentStatus, null)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM question_results WHERE quiz_id = ?').get(quiz.id).count, 0)

  const revealedFirst = engine.buildParticipantState(row(), first.token)
  assert.ok(revealedFirst.result)
  assert.equal(revealedFirst.result.personalized, true)
  assert.equal(revealedFirst.result.correctAnswer, 'Correct')
  assert.equal(revealedFirst.result.entries.length, 1, 'no other participant status may leak')
  assert.equal(revealedFirst.result.entries[0].status, 'correct')
  assert.equal(revealedFirst.participant.totalScore, 100)

  const stillHiddenSecond = engine.buildParticipantState(row(), second.token)
  assert.equal(stillHiddenSecond.result, null)
  assert.equal(stillHiddenSecond.participant.totalScore, 0)

  // Once everyone answers, the normal global reveal still fires for everyone.
  engine.submitAnswer(quiz.id, second.token, secondOptions.wrongId)
  const globalSecond = engine.buildParticipantState(row(), second.token)
  assert.equal(globalSecond.quiz.phase, 'result')
  assert.ok(globalSecond.result)
  assert.equal(globalSecond.result.personalized, undefined)
  assert.equal(globalSecond.result.entries.length, 1, 'only players on this variant appear in its result')
  assert.equal(globalSecond.participant.totalScore, 0)
})

await test('each player gets a different order while bonus slots keep their type', () => {
  const quiz = createQuiz(quizPayload(), { publish: true })
  const people = Array.from({ length: 5 }, (_, index) => registerParticipant(quiz.accessCode, `Order${index + 1}`))
  engine.startQuiz(quiz.id, quiz.ownerKey)

  const questions = db.prepare('SELECT * FROM questions WHERE quiz_id = ? ORDER BY position').all(quiz.id)
  const byId = new Map(questions.map((question) => [question.id, question]))
  const orders = people.map((person) => db
    .prepare('SELECT round_index, question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? ORDER BY round_index')
    .all(quiz.id, person.participant.id))

  const keys = orders.map((order) => order.map((row) => row.question_id).join(','))
  assert.equal(new Set(keys).size, keys.length, 'every player has their own order')
  for (const order of orders) {
    assert.equal(order.length, 20)
    assert.equal(new Set(order.map((row) => row.question_id)).size, 20, 'each player sees every question once')
    order.forEach((row, index) => {
      const original = questions[index]
      const assigned = byId.get(row.question_id)
      assert.equal(assigned.is_bonus, original.is_bonus, `round ${index + 1} keeps its bonus/normal type`)
    })
  }
  const firstBonusSlot = orders.map((order) => byId.get(order[4].question_id).id)
  assert.ok(new Set(firstBonusSlot).size > 1, 'bonus questions rotate among bonus slots')
})

await test('a single bonus question never moves from its slot', () => {
  const base = quizPayload()
  const quiz = createQuiz({
    ...base,
    questionCount: 3,
    questions: base.questions.slice(0, 3).map((question, index) => ({ ...question, bonus: index === 1 })),
  }, { publish: true })
  const people = [1, 2, 3].map((index) => registerParticipant(quiz.accessCode, `Solo${index}`))
  engine.startQuiz(quiz.id, quiz.ownerKey)
  const bonusId = db.prepare('SELECT id FROM questions WHERE quiz_id = ? AND position = 2').get(quiz.id).id
  for (const person of people) {
    const assigned = db
      .prepare('SELECT question_id FROM participant_question_orders WHERE quiz_id = ? AND participant_id = ? AND round_index = 1')
      .get(quiz.id, person.participant.id)
    assert.equal(assigned.question_id, bonusId)
  }
})
