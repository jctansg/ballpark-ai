// Freebuff Sites supplies the ASSETS binding for the built website, and DB
// (a D1 database) once one is added to the site's environment. Without DB the
// game still works; it just can't show how everyone else guessed.

const EPOCH = Date.UTC(2026, 11, 11) // day 1, as in src/game.js
const BUCKETS = 20 // per power of ten, as in src/crowd.js

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/** Today's puzzle number in UTC. Players are a day either side of it. */
export const utcDay = (now = Date.now()) => Math.floor((now - EPOCH) / 86_400_000) + 1

/** A valid guess report, or null. A guess of null only asks for the counts. */
export function check(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return null
  const { day, id, guess, player } = body
  const today = utcDay(now)
  if (!Number.isInteger(day) || day < today - 1 || day > today + 1) return null
  if (typeof id !== 'string' || !/^[a-z0-9]{1,24}$/.test(id)) return null
  if (typeof player !== 'string' || !/^[a-z0-9]{16,40}$/.test(player)) return null
  if (guess === null) return { day, id, player, bucket: null }
  if (typeof guess !== 'number' || !(guess >= 1 && guess <= 10_000)) return null
  return { day, id, player, bucket: Math.round(Math.log10(guess) * BUCKETS) }
}

const ready = new WeakMap()
function schema(db) {
  if (!ready.has(db)) {
    ready.set(
      db,
      db
        .prepare(
          'CREATE TABLE IF NOT EXISTS guesses (day INTEGER NOT NULL, question TEXT NOT NULL, player TEXT NOT NULL, bucket INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (day, question, player))',
        )
        .run()
        .catch((error) => {
          ready.delete(db)
          throw error
        }),
    )
  }
  return ready.get(db)
}

export async function guesses(request, env, now = Date.now()) {
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405)
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) return json({ error: 'Cross-origin request refused.' }, 403)
  if (!env.DB) return json({ error: 'This site has no database for guesses.' }, 503)
  let body = null
  try {
    body = await request.json()
  } catch {}
  const guess = check(body, now)
  if (!guess) return json({ error: 'Invalid guess.' }, 400)
  await schema(env.DB)
  if (guess.bucket !== null) {
    await env.DB.prepare('INSERT OR IGNORE INTO guesses (day, question, player, bucket, at) VALUES (?, ?, ?, ?, ?)')
      .bind(guess.day, guess.id, guess.player, guess.bucket, now)
      .run()
  }
  const { results } = await env.DB.prepare('SELECT bucket, COUNT(*) AS n FROM guesses WHERE day = ? AND question = ? GROUP BY bucket')
    .bind(guess.day, guess.id)
    .all()
  return json({ counts: results.map((row) => [row.bucket, row.n]) })
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === '/api/guess') return guesses(request, env)
    return env.ASSETS.fetch(request)
  },
}
