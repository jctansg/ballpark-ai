// Everyone's guesses. The site's worker keeps one guess per player per
// question (worker/index.js) and answers with how many fell in each bucket, a
// twentieth of a power of ten wide. Without a database (local development
// and the design preview) the page can draw a labelled sample crowd instead.
// AI-written questions work too: their ids are short base-36 hashes accepted
// by the worker's id check.

import { mulberry32 } from './game.js'

export const BUCKETS = 20 // buckets per power of ten

/**
 * Bucket index for a guess: a twentieth of a power of ten per bucket.
 * @param {number} g - guess ratio
 * @returns {number} bucket index (e.g. 1 → 0, 10 → 20)
 */
export const bucketOf = (g) => Math.round(Math.log10(g) * BUCKETS)

/**
 * How many other players were further from the answer than you, out of how
 * many. `counts` is [[bucket, players], ...] and includes your own guess.
 */
export function standing(counts, guess, answer) {
  const target = Math.log10(answer)
  const mine = Math.abs(bucketOf(guess) / BUCKETS - target)
  let total = 0
  let worse = 0
  for (const [b, n] of counts) {
    total += n
    if (Math.abs(b / BUCKETS - target) > mine + 1e-9) worse += n
  }
  return { worse, others: Math.max(0, total - 1) }
}

/**
 * FNV-1a string hash used to seed the deterministic sample crowd for a
 * comparison id, so the preview shows the same made-up guesses every reload.
 * @param {string} s
 * @returns {number} unsigned 32-bit hash
 */
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261)

/**
 * Made-up players for the preview, the same every time for a question. They
 * guess like people do: spread over about half a power of ten either side,
 * leaning low on big answers, and fond of round numbers.
 */
export function sampleCrowd(id, answer, guess) {
  const rand = mulberry32(hash(id))
  const centre = Math.log10(answer) - 0.06 * Math.log10(answer)
  const counts = new Map()
  const add = (log) => {
    const b = Math.round(log * BUCKETS)
    counts.set(b, (counts.get(b) || 0) + 1)
  }
  const players = 150 + Math.floor(rand() * 250)
  for (let k = 0; k < players; k++) {
    const z = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand())
    let log = centre + 0.45 * z
    if (log < 0 || log > 4) continue // nobody can guess outside 1× to 10,000×
    if (rand() < 0.3) {
      const e = Math.floor(log)
      const lead = [1, 2, 5, 10].reduce((best, m) => (Math.abs(Math.log10(m) + e - log) < Math.abs(Math.log10(best) + e - log) ? m : best))
      log = Math.log10(lead) + e
    }
    add(log)
  }
  if (guess != null) add(Math.log10(guess))
  return [...counts]
}

const PLAYER = 'ballpark:player'
/**
 * Random stable player id, kept in localStorage so one browser counts once.
 * Falls back to a fresh id when storage is unavailable.
 * @returns {string} 32 lowercase hex characters
 */
function player() {
  try {
    let id = localStorage.getItem(PLAYER)
    if (!/^[a-z0-9]{16,40}$/.test(id || '')) {
      id = crypto.randomUUID().replace(/-/g, '')
      localStorage.setItem(PLAYER, id)
    }
    return id
  } catch {
    return crypto.randomUUID().replace(/-/g, '')
  }
}

/**
 * Record your guess (once; null only asks for counts) and return everyone's.
 * @param {number} day - puzzle number
 * @param {string} id - question id (built-in id or AI hash id)
 * @param {number|null} guess - the ratio you guessed, or null
 * @returns {Promise<Array<[number, number]>>} [[bucket, players], ...]
 * @throws {Error} when the worker is missing or replies badly
 */
export async function report(day, id, guess) {
  const response = await fetch('api/guess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ day, id, guess, player: player() }),
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error(`guesses: ${response.status}`)
  const { counts } = await response.json()
  if (!Array.isArray(counts)) throw new Error('guesses: bad reply')
  return counts
}
