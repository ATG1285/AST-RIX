import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bonusMultiplierOf,
  calculateEarnedPoints,
  isBonusQuestion,
  isSpecialQuestion,
  multiplierBps,
  multiplierPercent,
  questionPointsTable,
} from '../scoring.js'

test('answer-order multipliers match the required percentages', () => {
  const expected = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 10]
  expected.forEach((percent, index) => {
    const order = index + 1
    assert.equal(multiplierPercent(multiplierBps(order)), percent, `order ${order}`)
  })
  assert.equal(multiplierBps(0), 0)
})

test('normal questions use base points times the order multiplier', () => {
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 1 }).earnedPoints, 100)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 2 }).earnedPoints, 90)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 3 }).earnedPoints, 80)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 10 }).earnedPoints, 10)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 15 }).earnedPoints, 10)
})

test('incorrect and unanswered answers receive zero', () => {
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: null }).earnedPoints, 0)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 0 }).earnedPoints, 0)
})

test('every fifth question doubles the points exactly once', () => {
  for (const position of [5, 10, 15, 20]) assert.equal(isSpecialQuestion(position), true)
  for (const position of [1, 2, 4, 6, 19, 21]) assert.equal(isSpecialQuestion(position), false)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 1, special: true }).earnedPoints, 200)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 2, special: true }).earnedPoints, 180)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 10, special: true }).earnedPoints, 20)
})

test('custom base points and integer rounding are exact', () => {
  assert.equal(calculateEarnedPoints({ basePoints: 75, answerOrder: 1 }).earnedPoints, 75)
  assert.equal(calculateEarnedPoints({ basePoints: 75, answerOrder: 2 }).earnedPoints, 68)
  assert.equal(calculateEarnedPoints({ basePoints: 33, answerOrder: 3 }).earnedPoints, 26)
  assert.equal(calculateEarnedPoints({ basePoints: 33, answerOrder: 3, special: true }).earnedPoints, 52)
})

test('full points table is available for display', () => {
  const table = questionPointsTable(100, true)
  assert.equal(table.length, 11)
  assert.deepEqual(table.slice(0, 4).map((row) => row.points), [200, 180, 160, 140])
})

test('creator-chosen bonus multipliers are applied and clamped to 2-5', () => {
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 1, special: true, multiplier: 3 }).earnedPoints, 300)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 2, special: true, multiplier: 5 }).earnedPoints, 450)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 1, special: true, multiplier: 9 }).earnedPoints, 500)
  assert.equal(calculateEarnedPoints({ basePoints: 100, answerOrder: 1, special: true, multiplier: 1 }).earnedPoints, 200)
  assert.equal(isBonusQuestion({ position: 7, is_bonus: 1, bonus_multiplier: 4 }), true)
  assert.equal(isBonusQuestion({ position: 5, is_bonus: 0, bonus_multiplier: 4 }), false)
  assert.equal(bonusMultiplierOf({ bonus_multiplier: 4 }), 4)
  assert.deepEqual(questionPointsTable(100, true, 3).slice(0, 2).map((row) => row.points), [300, 270])
})
