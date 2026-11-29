/** Client-side copy of the scoring reference table (server always calculates scores). */
export function multiplierBps(order) {
  if (!Number.isInteger(order) || order < 1) return 0
  if (order >= 10) return 1000
  return (11 - order) * 1000
}

export function calculateEarnedPoints({ basePoints, answerOrder, special = false, multiplier = 2 }) {
  const bps = multiplierBps(answerOrder)
  if (bps === 0) return { earnedPoints: 0, multiplierBps: 0 }
  const normal = Math.floor((Number(basePoints) * bps + 5000) / 10000)
  const bonusMultiplier = special ? Math.min(5, Math.max(2, Math.round(Number(multiplier) || 2))) : 1
  return { earnedPoints: normal * bonusMultiplier, multiplierBps: bps }
}

export function questionPointsTable(basePoints, special = false, multiplier = 2) {
  return Array.from({ length: 11 }, (_, index) => {
    const order = index + 1
    return {
      order,
      multiplier: Math.round(multiplierBps(order) / 100),
      points: calculateEarnedPoints({ basePoints, answerOrder: order, special, multiplier }).earnedPoints,
    }
  })
}
