// Pure game logic: the daily schedule, fresh local decks, reading a guess,
// scoring and sharing. Nothing here touches the DOM, so it is all covered by
// tests/game.test.js and tests/compare.test.js.

export const PER_DAY = 5
export const SECONDS = 20

// Day 1 of the daily schedule, as a local calendar date.
export const EPOCH = [2026, 12, 11]

const DAY_MS = 86_400_000

/**
 * Convert a calendar date to whole days since 1970-01-01 (UTC-based so DST
 * shifts never add or drop a day).
 * @param {number} y - year
 * @param {number} m - month, 1–12
 * @param {number} d - day of month
 * @returns {number}
 */
const civil = (y, m, d) => Date.UTC(y, m - 1, d) / DAY_MS

/**
 * The puzzle number for a local date: 1 on EPOCH, 2 the day after.
 * @param {Date} [date] - local date, defaults to now
 * @returns {number}
 */
export function dayNumber(date = new Date()) {
  return civil(date.getFullYear(), date.getMonth() + 1, date.getDate()) - civil(...EPOCH) + 1
}

/**
 * Milliseconds until the next local midnight, when the new daily set opens.
 * @param {Date} [date] - local date, defaults to now
 * @returns {number}
 */
export function msUntilTomorrow(date = new Date()) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  return next - date
}

/**
 * Small fast seeded PRNG (Mulberry32). Same seed → same sequence, which keeps
 * daily reshuffles and sample crowds reproducible.
 * @param {number} seed - integer seed
 * @returns {function(): number} RNG returning values in [0, 1)
 */
export function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Order a pool for one lap. Lap 0 keeps file order; later laps are a
 * Fisher–Yates shuffle seeded by the lap number.
 * @param {Array<string>} ids - all question ids
 * @param {number} lap - lap index (0 = first pass through the pool)
 * @returns {Array<string>} ids in play order for that lap
 */
function lapOrder(ids, lap) {
  const order = ids.slice()
  if (lap === 0) return order
  const rand = mulberry32(lap * 7919)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}

/**
 * The ids for one day. The pool is played in file order, five a day; once it
 * runs out, each further lap is a seeded reshuffle. A question never appears
 * twice in one day, even across a lap boundary.
 * @param {number} day - puzzle number (1 = EPOCH day)
 * @param {Array<string>} ids - all question ids
 * @param {number} [perDay] - questions per day (default 5)
 * @returns {Array<string>} the day's question ids
 */
export function dailyDeck(day, ids, perDay = PER_DAY) {
  const n = ids.length
  /* Cache each lap's order the first time it is touched; a day near a lap
     boundary would otherwise reshuffle the same lap more than once. */
  const laps = new Map()
  const at = (k) => {
    const lap = Math.floor(k / n)
    if (!laps.has(lap)) laps.set(lap, lapOrder(ids, lap))
    return laps.get(lap)[k % n]
  }
  const deck = []
  for (let k = Math.max(0, day - 1) * perDay; deck.length < Math.min(perDay, n); k++) {
    const id = at(k)
    if (!deck.includes(id)) deck.push(id)
  }
  return deck
}

/**
 * Pick a fresh set of ids that avoids questions already seen.
 * Unseen ids are shuffled and taken first; if fewer than `perDay` remain, the
 * gap is filled from the rest of the pool so a set is always full when the
 * pool is big enough. Used for every retry / new set beyond the daily one.
 * @param {Array<string>} ids - all available ids
 * @param {Iterable<string>} [exclude] - ids already played and to skip
 * @param {number} [perDay] - how many ids the set needs (default 5)
 * @param {function(): number} [rand] - RNG returning [0, 1); defaults to Math.random
 * @returns {Array<string>} up to `perDay` distinct ids
 */
export function freshDeck(ids, exclude = [], perDay = PER_DAY, rand = Math.random) {
  const skip = exclude instanceof Set ? exclude : new Set(exclude || [])
  /** Fisher–Yates shuffle on a copy, using the supplied RNG. */
  const shuffle = (list) => {
    const out = list.slice()
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      ;[out[i], out[j]] = [out[j], out[i]]
    }
    return out
  }
  const picked = shuffle(ids.filter((id) => !skip.has(id))).slice(0, perDay)
  if (picked.length < perDay) {
    for (const id of shuffle(ids.filter((id) => !picked.includes(id)))) {
      if (picked.length >= perDay) break
      picked.push(id)
    }
  }
  return picked
}

const NAMES = [
  [1e21, 'sextillion'],
  [1e18, 'quintillion'],
  [1e15, 'quadrillion'],
  [1e12, 'trillion'],
  [1e9, 'billion'],
  [1e6, 'million'],
]
const MULT = {
  hundred: 1e2, hundreds: 1e2, k: 1e3, thousand: 1e3, thousands: 1e3, lakh: 1e5,
  m: 1e6, mm: 1e6, mil: 1e6, mn: 1e6, million: 1e6, millions: 1e6, crore: 1e7,
  b: 1e9, bn: 1e9, bil: 1e9, billion: 1e9, billions: 1e9,
  t: 1e12, tn: 1e12, tril: 1e12, trillion: 1e12, trillions: 1e12,
  q: 1e15, quadrillion: 1e15, quadrillions: 1e15,
  quintillion: 1e18, quintillions: 1e18, sextillion: 1e21, sextillions: 1e21,
  dozen: 12,
}
const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹'

/**
 * Round a number to p significant figures.
 * @param {number} n
 * @param {number} [p] - significant figures (default 3)
 * @returns {number}
 */
export const sig = (n, p = 3) => +(+n).toPrecision(p)

/**
 * Turn an exponent into superscript digits, e.g. 15 → "¹⁵".
 * @param {number|string} e
 * @returns {string}
 */
export const sup = (e) => String(e).replace(/\d/g, (d) => SUP[d])

/**
 * Format a number in words: 42,000; 2.5 million; 7.5 quintillion.
 * @param {number} n
 * @param {number} [p] - significant figures
 * @returns {string} formatted number, or '?' when n is not finite
 */
export function fmt(n, p = 3) {
  if (!Number.isFinite(n)) return '?'
  n = sig(n, p)
  if (n >= 1e24) {
    const e = Math.floor(Math.log10(n))
    return `${sig(n / 10 ** e, p)} × 10${sup(e)}`
  }
  for (const [v, w] of NAMES) if (n >= v) return `${sig(n / v, p)} ${w}`
  return n.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

/**
 * Read a guess typed as a number or in words: "2.5 million", "4e9",
 * "10^15", "1.5 x 10^12", "300k", "a billion".
 * @param {string} raw - user text
 * @returns {number|null} positive number, or null when unreadable
 */
export function parse(raw) {
  let s = String(raw).toLowerCase().replace(/[,_]/g, '').replace(/[×*]/g, 'x').replace(/\s+/g, ' ').trim()
  if (!s) return null
  s = s
    .replace(/^(about|around|roughly|maybe|~)\s*/, '')
    .replace(/^(a|an|one)\s+(?=[a-z])/, '1 ')
    .replace(/^half\s+(a\s+)?/, '0.5 ')
  let n
  let rest
  let m = s.match(/^(?:(\d*\.?\d+)\s*x\s*)?10\s*(?:\^|xx)\s*(\d+(?:\.\d+)?)\s*(.*)$/)
  if (m) {
    n = (m[1] ? +m[1] : 1) * 10 ** +m[2]
    rest = m[3]
  } else {
    m = s.match(/^(\d*\.?\d+(?:e[+-]?\d+)?)\s*(.*)$/)
    if (!m) return null
    n = +m[1]
    rest = m[2]
  }
  for (const w of rest.split(/\s+/).filter(Boolean)) {
    const k = MULT[w.replace(/\.$/, '')]
    if (!k) return null
    n *= k
  }
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Score a guess against the true ratio. 100 for a perfect guess, minus 50
 * for every factor of 10 off, never below 0.
 * @param {number|null} guess - the player's ratio (null = no guess)
 * @param {number} answer - the true ratio
 * @returns {number} points 0–100
 */
export function points(guess, answer) {
  if (guess == null) return 0
  return Math.round(100 * Math.max(0, 1 - Math.abs(Math.log10(guess / answer)) / 2))
}

/**
 * Split how far a guess was off into a rounded factor and a direction.
 * Returns null when the guess is within 5% of the answer.
 * @param {number} guess
 * @param {number} answer
 * @returns {{off: number, dir: 'high'|'low'}|null}
 */
export function missParts(guess, answer) {
  const r = guess / answer
  const off = sig(r >= 1 ? r : 1 / r, 2)
  if (off < 1.05) return null
  return { off, dir: r > 1 ? 'high' : 'low' }
}

/**
 * English miss line: "3.2× low", "40× high", or null within 5%.
 * The UI builds its localized version from missParts().
 * @param {number} guess
 * @param {number} answer
 * @returns {string|null}
 */
export function missBy(guess, answer) {
  const p = missParts(guess, answer)
  return p ? `${fmt(p.off, 2)}× ${p.dir}` : null
}

export const GRADES = [
  { min: 90, tone: 'great', word: 'Bullseye', emoji: '🟩' },
  { min: 60, tone: 'good', word: 'In the ballpark', emoji: '🟨' },
  { min: 30, tone: 'fair', word: 'Not bad', emoji: '🟧' },
  { min: 0, tone: 'miss', word: 'Way off', emoji: '🟥' },
]

/**
 * Band a score falls in (word, tone and share emoji).
 * @param {number} p - points 0–100
 * @returns {{min: number, tone: string, word: string, emoji: string}}
 */
export const grade = (p) => GRADES.find((g) => p >= g.min)

/**
 * Shareable summary of a finished set: "Ballpark #3 305/500" plus one
 * coloured square per round and an optional link.
 * @param {number} day - puzzle number
 * @param {Array<{p: number}>} results - per-round scores
 * @param {string} [url] - link to append
 * @returns {string}
 */
export function shareText(day, results, url = '') {
  const total = results.reduce((s, r) => s + r.p, 0)
  const row = results.map((r) => grade(r.p).emoji).join('')
  return `Ballpark #${day} ${total}/${PER_DAY * 100}\n${row}${url ? `\n${url}` : ''}`
}
