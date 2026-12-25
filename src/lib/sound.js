// Small synthesized sounds (Web Audio), so there are no files to load.
// Browsers only start audio after a tap or key press, so `unlock` is wired to
// the first one; every sound before that is silently skipped.

const KEY = 'ballpark:muted'
let ctx = null
let muted = false
try {
  muted = localStorage.getItem(KEY) === '1'
} catch {}

/**
 * Create or resume the shared AudioContext after the first tap or key press.
 * Safe to call on every user gesture; failures are ignored silently.
 */
export function unlock() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {})
    return
  }
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC) return
  try {
    ctx = new AC()
  } catch {
    ctx = null
  }
}

/**
 * Whether the player has muted sound effects (persisted in localStorage).
 * @returns {boolean}
 */
export const isMuted = () => muted

/**
 * Mute or unmute sound effects and remember the choice for future visits.
 * Storage errors (private mode, disabled storage) are ignored so muting still
 * works for the current page.
 * @param {boolean} value
 */
export function setMuted(value) {
  muted = value
  try {
    localStorage.setItem(KEY, value ? '1' : '0')
  } catch {}
}

/**
 * Play one short synthesized tone with a quick attack and decay envelope.
 * @param {number} freq - starting frequency in Hz
 * @param {object} [opts] - {at: delay in s, dur: length in s, type: oscillator type, gain: peak gain, to: end frequency for a slide}
 */
function tone(freq, { at = 0, dur = 0.12, type = 'sine', gain = 0.12, to = null } = {}) {
  if (muted || !ctx || ctx.state !== 'running') return
  const t = ctx.currentTime + at
  const osc = ctx.createOscillator()
  const amp = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t)
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur)
  amp.gain.setValueAtTime(0.0001, t)
  amp.gain.exponentialRampToValueAtTime(gain, t + 0.01)
  amp.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  osc.connect(amp).connect(ctx.destination)
  osc.start(t)
  osc.stop(t + dur + 0.02)
}

/**
 * Convert a MIDI note number to its frequency in Hz (A4 = note 69 = 440 Hz).
 * @param {number} n
 * @returns {number}
 */
const NOTE = (n) => 440 * 2 ** ((n - 69) / 12)

export const sfx = {
  /** A click as the answer rolls up, rising in pitch as it nears the end (t from 0 to 1). */
  roll(t) {
    tone(NOTE(60 + t * 24), { dur: 0.04, type: 'triangle', gain: 0.05 })
  },
  /** The last five seconds. */
  tick(secondsLeft) {
    tone(secondsLeft <= 1 ? 1320 : 990, { dur: 0.06, type: 'square', gain: 0.035 })
  },
  /** The reveal, by how good the guess was. */
  result(p) {
    if (p >= 90) [72, 76, 79, 84].forEach((n, i) => tone(NOTE(n), { at: i * 0.07, dur: 0.22, type: 'triangle', gain: 0.11 }))
    else if (p >= 60) [72, 79].forEach((n, i) => tone(NOTE(n), { at: i * 0.09, dur: 0.2, type: 'triangle', gain: 0.1 }))
    else if (p >= 30) tone(NOTE(67), { dur: 0.22, type: 'triangle', gain: 0.1 })
    else tone(196, { dur: 0.35, type: 'sawtooth', gain: 0.05, to: 98 })
  },
  /** Time ran out with no guess. */
  buzz() {
    tone(150, { dur: 0.4, type: 'square', gain: 0.04, to: 110 })
  },
  /** The day's final score. */
  finish(total) {
    const notes = total >= 400 ? [67, 72, 76, 79, 84] : total >= 250 ? [67, 72, 76] : [64, 67]
    notes.forEach((n, i) => tone(NOTE(n), { at: i * 0.1, dur: 0.3, type: 'triangle', gain: 0.1 }))
  },
}
