/**
 * Pure scoring helpers. All arithmetic is done with integer basis points so
 * floating-point drift can never change an awarded score.
 *
 * Answer-order multipliers (basis points):
 *   1st 10000, 2nd 9000, 3rd 8000 ... 9th 2000, 10th+) 1000
 */

export function multiplierBps(answerOrder) {
  if (!Number.isInteger(answerOrder) || answerOrder < 1) return 0
  if (answerOrder >= 10) return 1000
  return (11 - answerOrder) * 1000
}

/**
 * Legacy helper kept for the classic 20-question layout. Live quizzes use the
 * creator's explicit `is_bonus` flag via isBonusQuestion() instead.
 */
export function isSpecialQuestion(questionPosition) {
  return Number.isInteger(questionPosition) && questionPosition > 0 && questionPosition % 5 === 0
}

export function isBonusQuestion(row) {
  if (!row) return false
  if (row.is_bonus !== undefined) return Boolean(row.is_bonus)
  if (row.bonus !== undefined) return Boolean(row.bonus)
  return isSpecialQuestion(row.position)
}

export function bonusMultiplierOf(row) {
  const value = Number(row?.bonus_multiplier ?? row?.bonusMultiplier ?? 2)
  return Number.isFinite(value) ? Math.min(5, Math.max(2, Math.round(value))) : 2
}

export function calculateEarnedPoints({ basePoints, answerOrder, special = false, multiplier = 2 }) {
  const bps = multiplierBps(answerOrder)
  const specialMultiplier = special ? bonusMultiplierOf({ bonus_multiplier: multiplier }) : 1
  if (bps === 0) {
    return { earnedPoints: 0, multiplierBps: 0, specialMultiplier }
  }
  const normalPoints = Math.floor((Number(basePoints) * bps + 5000) / 10000)
  return {
    earnedPoints: normalPoints * specialMultiplier,
    multiplierBps: bps,
    specialMultiplier,
  }
}

export function multiplierPercent(bps) {
  return Math.round(Number(bps) / 100)
}

export function questionPointsTable(basePoints, special = false, multiplier = 2) {
  return Array.from({ length: 11 }, (_, index) => {
    const order = index + 1
    return {
      order,
      multiplier: multiplierPercent(multiplierBps(order)),
      points: calculateEarnedPoints({ basePoints, answerOrder: order, special, multiplier }).earnedPoints,
    }
  })
}
