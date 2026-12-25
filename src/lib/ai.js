/*
 * AI helpers — bring your own key (BYOK).
 *
 * The browser talks straight to any OpenAI-compatible chat completions
 * endpoint configured in AI settings. Nothing is sent to a server of ours.
 * The same conventions as the other -ai tools:
 *   resolveEndpoint()  — normalizes a base URL to …/chat/completions
 *   chat()             — one request with a 25 s timeout and friendly errors
 *   parseQuestionsReply() / validateQuestion() — the guard rail: every
 *                        model reply is parsed and checked before it can
 *                        reach the game. Invalid questions are refused and
 *                        the model is asked again; the local pool fills gaps.
 */

/* Default endpoint settings; stored in localStorage by app.js. */
export const DEFAULT_CFG = { baseUrl: '', apiKey: '', model: '', temperature: 0.6 }

/* The icon used when a model names an icon we do not ship. */
const FALLBACK_ICON = 'Sparkles'

/** Question ratio limits shared with the game (B is between 1.5× and 10,000× A). */
export const MIN_RATIO = 1.5
export const MAX_RATIO = 10_000

/**
 * Normalize a user-entered base URL into a full chat-completions endpoint:
 * keeps an explicit …/chat/completions URL, appends /chat/completions to a
 * versioned base (…/v1), and prefixes /v1/ otherwise.
 * @param {string} raw - user-entered base URL or endpoint
 * @returns {string} resolved endpoint URL, or '' when input is empty
 */
export function resolveEndpoint(raw) {
  let u = String(raw || '').trim().replace(/\s+/g, '')
  if (!u) return ''
  u = u.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(u)) return u
  if (/\/v\d+[a-z0-9]*$/i.test(u)) return u + '/chat/completions'
  return u + '/v1/chat/completions'
}

/**
 * Derive the OpenAI-compatible /models listing URL from the configured base URL.
 * @param {string} baseUrl - configured base URL
 * @returns {string}
 */
export function modelsEndpoint(baseUrl) {
  return resolveEndpoint(baseUrl).replace(/\/chat\/completions$/i, '') + '/models'
}

/**
 * Build request headers for a chat call: JSON content type plus a Bearer
 * Authorization header when apiKey is set.
 * @param {{apiKey?: string}} cfg - settings object
 * @returns {Object<string,string>} headers map
 */
export function authHeaders(cfg) {
  const h = { 'Content-Type': 'application/json' }
  if (cfg.apiKey && cfg.apiKey.trim()) h.Authorization = 'Bearer ' + cfg.apiKey.trim()
  return h
}

/**
 * Whether the settings can serve model calls: baseUrl and model must be set,
 * and an API key is required unless the endpoint is not api.openai.com
 * (self-hosted gateways may be open).
 * @param {{baseUrl?: string, apiKey?: string, model?: string}} cfg - settings object
 * @returns {boolean}
 */
export function modelReady(cfg) {
  if (!String(cfg.baseUrl || '').trim() || !String(cfg.model || '').trim()) return false
  if (cfg.apiKey && cfg.apiKey.trim()) return true
  return !/api\.openai\.com/i.test(cfg.baseUrl)
}

/**
 * Map a thrown fetch/chat error to a friendly localized message.
 * AbortError → timeout, TypeError → unreachable, errors carrying a status
 * keep their message, anything else falls back to err.message or a generic
 * string.
 * @param {*} err - error thrown by fetch() or chat()
 * @param {function(string, object=): string} t - translator
 * @returns {string}
 */
export function describeFetchError(err, t) {
  if (err && err.name === 'AbortError') return t('err.timeout')
  if (err && err.status) return err.message
  if (err instanceof TypeError) return t('err.unreachable')
  return (err && err.message) || t('err.generic')
}

/**
 * POST one chat-completions request to the configured endpoint.
 * Aborts after 25 s and unwraps array-shaped content parts (some providers
 * return content as [{type:'text', text:…}] rather than a plain string).
 * @param {Array<{role: string, content: string}>} messages - OpenAI-style messages
 * @param {{baseUrl: string, apiKey?: string, model: string, temperature?: number}} cfg - endpoint settings
 * @param {{temperature?: number, maxTokens?: number, t: function(string, object=): string}} opts - overrides and translator
 * @returns {Promise<string>} the assistant's text content, trimmed
 * @throws {Error} localized message on missing endpoint, network failure,
 *   HTTP error (err.status set), non-JSON response, or empty reply
 */
export async function chat(messages, cfg, opts = {}) {
  const { t } = opts
  const url = resolveEndpoint(cfg.baseUrl)
  if (!url) throw new Error(t('err.noEndpoint'))
  const body = {
    model: cfg.model,
    messages,
    temperature: opts.temperature != null ? opts.temperature : Number(cfg.temperature),
    max_tokens: opts.maxTokens || 200,
    stream: false,
  }
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 25000) : null
  let res
  try {
    res = await fetch(url, { method: 'POST', headers: authHeaders(cfg), body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined })
  } catch (err) {
    if (timer) clearTimeout(timer)
    throw new Error(describeFetchError(err, t))
  }
  if (timer) clearTimeout(timer)
  if (!res.ok) {
    let detail = ''
    try {
      const txt = await res.text()
      try {
        const j = JSON.parse(txt)
        detail = (j && j.error && (j.error.message || j.error)) || j.message || ''
      } catch {
        detail = txt
      }
    } catch {}
    const err = new Error(t('err.requestFailed', { status: res.status }) + (detail ? ': ' + String(detail).slice(0, 240) : ''))
    err.status = res.status
    throw err
  }
  let data
  try {
    data = await res.json()
  } catch {
    throw new Error(t('err.notJson'))
  }
  const msg = data && data.choices && data.choices[0] && data.choices[0].message
  let content = msg ? msg.content : ''
  if (Array.isArray(content)) content = content.map((c) => (c && (c.text || c.content)) || '').join('')
  content = String(content || '').trim()
  if (!content) throw new Error(t('err.emptyReply'))
  return content
}

/**
 * Normalize a question's text into a comparison key so the same question is
 * never dealt twice (lowercase, collapsed spaces, no trailing "?" or quotes).
 * @param {string} text
 * @returns {string}
 */
export function questionKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[“”„«»"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\?+$/, '')
    .trim()
}

/**
 * Small stable string hash rendered as base 36 (used for AI question ids).
 * @param {string} text
 * @returns {string}
 */
function hash36(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

/**
 * Scan text starting at the first `{` or `[` and return the balanced JSON
 * block that closes it. Skips over braces inside quoted strings and honours
 * backslash escapes, so markdown fences or prose around the JSON are fine.
 * @param {string} text - raw model reply
 * @returns {*} parsed JSON value, or null when no valid JSON block is found
 */
export function extractJson(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '')
  let start = -1
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{' || s[i] === '[') {
      start = i
      break
    }
  }
  if (start < 0) return null
  const open = s[start]
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) {
        if (ch !== close) return null
        try {
          return JSON.parse(s.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/**
 * Pull the raw question objects out of a model reply. Tolerates markdown
 * fences, prose around the JSON, `{questions:[…]}`, `{items:[…]}` or a bare
 * array. Does NOT validate the questions — validateQuestion() does that.
 * @param {string} raw - raw model response text
 * @returns {Array<object>} raw question objects (never null)
 */
export function parseQuestionsReply(raw) {
  const data = extractJson(raw)
  if (!data) return []
  if (Array.isArray(data)) return data
  for (const key of ['questions', 'items', 'comparisons', 'pairs']) {
    if (Array.isArray(data[key])) return data[key]
  }
  return data.q || data.question ? [data] : []
}

/**
 * Validate and normalize one raw question from a model. A question is
 * accepted only when it has a readable prompt, two sides with names, and a
 * ratio inside the game's 1.5×–10,000× range. Unknown icons fall back to
 * Sparkles; unsafe or missing links are dropped. Rejects duplicates when
 * their comparison key is in `seen`.
 * @param {*} raw - one raw object from the model
 * @param {Object<string, *>} icons - the shipped Lucide icon map
 * @param {Set<string>} [seen] - comparison keys already in use (mutated with the new key)
 * @returns {object|null} normalized question, or null when the raw question is invalid
 */
export function validateQuestion(raw, icons, seen) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  let q = String(raw.q || raw.question || '').replace(/\s+/g, ' ').trim()
  if (q.length < 8) return null
  if (!q.endsWith('?')) q += '?'
  const key = questionKey(q)
  if (seen && seen.has(key)) return null

  const side = (s) => {
    if (!s || typeof s !== 'object') return null
    const name = String(s.name || s.label || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!name) return null
    const value = String(s.value == null ? '' : s.value).replace(/\s+/g, ' ').trim().slice(0, 48)
    const icon = typeof s.icon === 'string' && icons && icons[s.icon] ? s.icon : FALLBACK_ICON
    return { name, value, icon }
  }
  const a = side(raw.a || raw.left || raw.smaller)
  const b = side(raw.b || raw.right || raw.bigger)
  if (!a || !b || a.name.toLowerCase() === b.name.toLowerCase()) return null

  const r = Number(raw.r != null ? raw.r : raw.ratio != null ? raw.ratio : raw.times)
  if (!Number.isFinite(r) || r < MIN_RATIO || r > MAX_RATIO) return null

  const showRaw = raw.show != null ? String(raw.show).replace(/\s+/g, ' ').trim().slice(0, 20) : ''
  const how = String(raw.how || raw.why || raw.explanation || '').replace(/\s+/g, ' ').trim().slice(0, 240)
  const urlRaw = String(raw.url || raw.source || '').trim()
  const url = /^https:\/\/[^\s]+$/i.test(urlRaw) ? urlRaw.slice(0, 300) : ''

  const question = {
    id: 'ai' + hash36(key),
    q,
    a,
    b,
    r,
    how,
    url,
    source: 'ai',
  }
  if (showRaw) question.show = showRaw
  if (seen) seen.add(key)
  return question
}

/**
 * Build the chat messages that ask the model for a fresh set of comparisons.
 * The instructions stay English; the model is told to write the question and
 * side texts in the page's language. Recently played questions are listed as
 * "do not repeat" so every retry brings something new.
 * @param {number} count - how many questions are still needed
 * @param {Array<string>} exclude - recently played question texts (or ids)
 * @param {string} langName - human name of the UI language (e.g. "Japanese")
 * @param {Object<string, *>} icons - shipped icon map (allowed names)
 * @returns {Array<{role: string, content: string}>}
 */
export function buildQuestionMessages(count, exclude, langName, icons) {
  const iconNames = Object.keys(icons || {}).join(', ')
  const avoid = (exclude || []).filter(Boolean).slice(-40)
  const system = [
    'You are the question writer for Ballpark, a game of sizing one thing against another.',
    'Write comparisons where B is between 1.5 and 10,000 times bigger, longer, heavier, faster or more numerous than A.',
    'Use real, widely known facts that a curious adult can reason about. Avoid sums, trick questions and anything above 10,000 or below 1.5.',
    'B must be the bigger side: the ratio r = value of B / value of A.',
    'Write every "q", every side "name" and "value", and every "how" in ' + langName + '.',
    'Each side has a "name", a short "value" with units, and a Lucide icon name from this list: ' + iconNames + '.',
    'Reply with one JSON object and nothing else:',
    '{"questions":[{"q":"<question ending with ?>","a":{"name":"...","icon":"...","value":"..."},"b":{"name":"...","icon":"...","value":"..."},"r":12.5,"how":"<one line explaining the answer>","url":"https://..."}]}',
  ].join('\n')
  const user = [
    'Write ' + count + ' fresh comparison questions.',
    'Each ratio must be a number between 1.5 and 10000. Give a real source URL in "url" when possible.',
    avoid.length ? 'Do not repeat or closely paraphrase these earlier questions:\n' + avoid.map((x) => '- ' + String(x).slice(0, 110)).join('\n') : '',
    'Reply with JSON only.',
  ]
    .filter(Boolean)
    .join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/**
 * Ask the model for up to `count` valid, fresh comparison questions.
 * Retries up to 3 times: invalid or duplicate questions are dropped, the
 * model is told what went wrong, and only the still-missing number is asked
 * for. Valid questions collected so far are kept across attempts.
 * @param {{baseUrl: string, apiKey?: string, model: string, temperature?: number}} cfg - endpoint settings
 * @param {object} opts - request options
 * @param {number} opts.count - how many questions are needed (usually a full set)
 * @param {Iterable<string>} [opts.exclude] - question texts / keys already played
 * @param {string} opts.langName - UI language name for the model to write in
 * @param {Object<string, *>} opts.icons - shipped icon map
 * @param {function(string, object=): string} opts.t - translator for errors
 * @returns {Promise<Array<object>>} accepted questions (0…count); fewer than
 *   count means the model could not produce enough valid ones
 * @throws {Error} endpoint/network errors from chat()
 */
export async function requestQuestions(cfg, opts) {
  const { count, exclude = [], langName, icons, t } = opts
  const seenKeys = new Set()
  const acceptKeys = new Set()
  const accepted = []
  const messages = buildQuestionMessages(count, [...exclude], langName, icons)
  const maxAttempts = 3
  let lastRaw = ''
  for (let attempt = 1; attempt <= maxAttempts && accepted.length < count; attempt++) {
    const need = count - accepted.length
    if (attempt > 1) {
      /* Ask only for the remaining number, with the previous refusal as context. */
      messages.push({ role: 'assistant', content: String(lastRaw).slice(0, 2500) })
      messages.push({
        role: 'user',
        content:
          'Only ' + accepted.length + ' of ' + count + ' questions were valid. I still need ' + need + ' more. ' +
          'Every item needs q (ending with ?), a and b with name and value, and r between 1.5 and 10000. ' +
          (excludeKeysText(acceptKeys) ? 'Do not repeat: ' + excludeKeysText(acceptKeys) + '. ' : '') +
          'Reply with JSON only.',
      })
    }
    lastRaw = await chat(messages, cfg, { temperature: cfg.temperature, maxTokens: 900, t })
    const rawList = parseQuestionsReply(lastRaw)
    for (const raw of rawList) {
      if (accepted.length >= count) break
      const item = validateQuestion(raw, icons, seenKeys)
      if (!item) continue
      const key = questionKey(item.q)
      if (acceptKeys.has(key)) continue
      acceptKeys.add(key)
      accepted.push(item)
    }
  }
  return accepted
}

/**
 * Small helper: join the comparison keys of accepted questions for the retry prompt.
 * @param {Set<string>} keys
 * @returns {string}
 */
function excludeKeysText(keys) {
  return [...keys].slice(-12).join(' | ')
}

/**
 * Pull the human language name for the AI prompt from the page's html lang
 * attribute (e.g. "ja" → "Japanese", "vi" → "Vietnamese").
 * @param {string} tag - BCP-47-ish language tag
 * @returns {string}
 */
export function languageName(tag) {
  const names = {
    en: 'English', zh: 'Chinese', hi: 'Hindi', es: 'Spanish', fr: 'French', id: 'Indonesian',
    pt: 'Portuguese', ru: 'Russian', ar: 'Arabic', ja: 'Japanese', ko: 'Korean', vi: 'Vietnamese',
  }
  const code = String(tag || 'en').slice(0, 2).toLowerCase()
  return names[code] || 'English'
}
