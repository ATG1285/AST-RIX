import assert from 'node:assert/strict'
import test from 'node:test'
import { generateQuizWithAI } from '../ai.js'

test('AI draft is normalized into the quiz editor shape', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: JSON.stringify({
          title: 'Space Quiz',
          description: 'A space challenge',
          category: 'Science',
          questions: Array.from({ length: 5 }, (_, index) => ({
            text: `Question ${index + 1}`,
            options: ['First', 'Second', 'Third'],
            correctIndex: 1,
            bonus: index === 4,
            bonusMultiplier: 3,
            timeLimit: null,
          })),
        }),
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })

  try {
    const draft = await generateQuizWithAI({
      topic: 'space',
      questionCount: 5,
      difficulty: 'medium',
      apiKey: 'test-key',
      basePoints: 100,
      bonusMultiplier: 2,
    })

    assert.equal(draft.title, 'Space Quiz')
    assert.equal(draft.questionCount, 5)
    assert.equal(draft.questions.length, 5)
    assert.deepEqual(draft.questions[0].options.map((option) => option.text), ['First', 'Second', 'Third'])
    assert.equal(draft.questions[0].correctIndex, 1)
    assert.equal(draft.questions[0].bonus, false)
    assert.equal(draft.questions[4].bonus, true)
    assert.equal(draft.questions[4].bonusMultiplier, 3)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('AI draft rejects a missing API key', async () => {
  await assert.rejects(
    () => generateQuizWithAI({ topic: 'space', questionCount: 5 }),
    /Enter an API key/,
  )
})

test('competitive AI draft produces exact fresh question groups for four rounds', async () => {
  const originalFetch = globalThis.fetch
  let capturedBody = null
  globalThis.fetch = async (_url, options) => {
    capturedBody = JSON.parse(options.body)
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            title: 'Tournament Draft',
            description: 'Four rounds',
            category: 'General',
            questions: Array.from({ length: 12 }, (_, index) => ({
              text: `Round question ${index + 1}`,
              round: Math.floor(index / 3) + 1,
              options: ['Correct', 'Wrong'],
              correctIndex: 0,
              bonus: false,
            })),
          }),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const draft = await generateQuizWithAI({
      topic: 'general knowledge',
      mode: 'competitive',
      questionsPerRound: 3,
      questionCount: 12,
      difficulty: 'hard',
      apiKey: 'test-key',
      basePoints: 100,
      bonusMultiplier: 2,
    })

    assert.equal(draft.mode, 'competitive')
    assert.equal(draft.roundCount, 4)
    assert.equal(draft.questionsPerRound, 3)
    assert.equal(draft.questionCount, 12)
    assert.equal(draft.requiredQuestionCount, 12)
    assert.deepEqual(
      Array.from(new Set(draft.questions.map((question) => question.round))),
      [1, 2, 3, 4],
    )
    assert.match(capturedBody.messages[0].content, /exactly 12 questions/)
    assert.match(capturedBody.messages[0].content, /fresh questions/)

    globalThis.fetch = async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        questions: Array.from({ length: 11 }, (_, index) => ({
          text: `Question ${index + 1}`,
          options: ['A', 'B'],
          correctIndex: 0,
        })),
      }) } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    await assert.rejects(
      () => generateQuizWithAI({
        topic: 'general knowledge',
        mode: 'competitive',
        questionsPerRound: 3,
        questionCount: 12,
        apiKey: 'test-key',
      }),
      /needs 12 \(3 per round × 4 rounds\)/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
