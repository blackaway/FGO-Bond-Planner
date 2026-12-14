export const appleKeys = ['gold_apple', 'silver_apple', 'blue_apple', 'copper_apple'] as const
type Apple = typeof appleKeys[number]

export function appleRecovery(apMax?: number | null): Record<Apple, number | null> {
  return {
    gold_apple: apMax && apMax > 0 ? apMax : null,
    silver_apple: apMax && apMax >= 2 ? Math.floor(apMax / 2) : null,
    blue_apple: 40,
    copper_apple: 10,
  }
}

export function planAppleUse(requiredAp: number, stock: Record<string, number | null>, apMax?: number | null) {
  const recovery = appleRecovery(apMax)
  const counts: Record<Apple, number> = {gold_apple: 0, silver_apple: 0, blue_apple: 0, copper_apple: 0}
  if (appleKeys.some(key => stock[key] == null || (stock[key] !== 0 && recovery[key] == null))) return null

  const available = appleKeys.flatMap(key => {
    const count = stock[key]
    const ap = recovery[key]
    return count && ap ? [{key, count, ap}] : []
  }).sort((a, b) => b.ap - a.ap)
  let remaining = requiredAp
  for (const apple of available) {
    if (remaining <= 0) break
    const count = Math.min(apple.count, Math.floor(remaining / apple.ap))
    counts[apple.key] += count
    apple.count -= count
    remaining -= count * apple.ap
    if (remaining === 0 || !apple.count) continue

    // One apple can finish the plan. Pick the smallest available refill that covers it.
    const final = available.filter(item => item.count > 0 && item.ap >= remaining).at(-1)
    if (final) {
      counts[final.key] += 1
      remaining -= final.ap
    }
  }
  return {counts, shortage: Math.max(0, remaining), surplus: Math.max(0, -remaining)}
}
