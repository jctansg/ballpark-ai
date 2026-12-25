/*
 * Ballpark AI — game + application logic (vanilla JS, bundled by Astro).
 *
 * Game: five "how many times bigger?" comparisons a day. The built-in pool
 * (src/lib/pairs.js) supplies the daily set. When the player finishes it and
 * presses "Play a new set" (retry / continue beyond the initial set), each
 * press asks the connected AI (if any) to write five FRESH comparisons; every
 * question is validated before use, the model is retried on bad replies, and
 * the local pool fills any gap. Without an AI, a shuffled unseen local set is
 * used instead.
 *
 * AI: bring your own key (BYOK). Any OpenAI-compatible chat completions
 * endpoint configured in the AI settings sheet can write questions; the key
 * stays in this browser's localStorage. See src/lib/ai.js for the API helpers.
 *
 * Storage: localStorage key `ballpark-ai:day:<day>` keeps the day's progress
 * (including any AI-written set), and `ballpark-ai:settings` keeps the AI
 * settings.
 */

import { BUCKETS, report, sampleCrowd, standing } from '../lib/crowd.js';
import {
  PER_DAY, SECONDS, dailyDeck, dayNumber, fmt, grade, missParts, msUntilTomorrow,
  parse, points, shareText, sig, freshDeck,
} from '../lib/game.js';
import { ICONS, glyph } from '../lib/icons.js';
import { PAIRS as BASE_PAIRS } from '../lib/pairs.js';
import { localizePairs, readPairOverrides } from '../lib/pairs-localize.js';
import { isMuted, setMuted, sfx, unlock } from '../lib/sound.js';
import { t } from '../lib/i18n.js';
import {
  DEFAULT_CFG, authHeaders, chat, describeFetchError, languageName, modelReady as cfgReady,
  modelsEndpoint, questionKey, requestQuestions, resolveEndpoint,
} from '../lib/ai.js';

/* Query a single element. */
const $ = (selector) => document.querySelector(selector);
/* Query all matching elements as an array. */
const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

/* Escape a value for safe interpolation into HTML. */
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Built-in pool in the page language: the English pool with the current
   locale's embedded translations merged over it (see pairs-localize.js). */
const PAIRS = localizePairs(BASE_PAIRS, readPairOverrides());
const byId = new Map(PAIRS.map((x) => [x.id, x]));
const day = dayNumber();
const dailyIds = dailyDeck(day, PAIRS.map((x) => x.id));
const KEY = `ballpark-ai:day:${day}`;
const CFG_KEY = 'ballpark-ai:settings';
/* Internal locale code of this static page ('en', 'zh', ..., 'vn'). */
const PAGE_LANG = document.documentElement.dataset.lang || 'en';
/* Development shows a labelled sample crowd; the built site hides the crowd
   when the Worker/DB cannot answer. */
const SAMPLE = import.meta.env.DEV;

const ICON = {
  volume:
    '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
  muted:
    '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
};
/** Inline SVG icon markup for the few UI glyphs built in JS. */
const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

/* ------------------------------------------------------------------ *
 * AI settings (BYOK) — persisted separately from game progress
 * ------------------------------------------------------------------ */
const S = { cfg: Object.assign({}, DEFAULT_CFG) };

/** Persist AI endpoint settings to localStorage; storage errors are ignored. */
function saveCfg() {
  try {
    localStorage.setItem(CFG_KEY, JSON.stringify({ cfg: S.cfg }));
  } catch {}
}

/** Load persisted AI settings into S.cfg, merged over DEFAULT_CFG. */
function loadCfg() {
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
  } catch {
    d = null;
  }
  if (d && d.cfg) S.cfg = Object.assign({}, DEFAULT_CFG, d.cfg);
}

/* ------------------------------------------------------------------ *
 * Saved progress
 * ------------------------------------------------------------------ */

/**
 * Whether a parsed saved state is still valid for today. Daily sets must
 * match today's deck; custom (AI or local reshuffle) sets must contain five
 * complete question objects.
 * @param {*} s - parsed localStorage value
 * @returns {boolean}
 */
function validState(s) {
  if (!s || typeof s !== 'object') return false;
  if (!['ready', 'guess', 'shown', 'done'].includes(s.phase)) return false;
  if (!Array.isArray(s.res) || s.res.length > PER_DAY) return false;
  if (s.mode === 'daily') return Array.isArray(s.deck) && s.deck.join() === dailyIds.join();
  if (s.mode === 'local' || s.mode === 'ai') {
    if (!Array.isArray(s.custom) || s.custom.length !== PER_DAY) return false;
    return s.custom.every(
      (x) => x && typeof x.q === 'string' && typeof x.r === 'number' && x.id && x.a && x.b && x.a.name && x.b.name,
    );
  }
  return false;
}

/** Fresh default state for today's daily set. */
function freshState() {
  return { mode: 'daily', deck: dailyIds.slice(), custom: null, phase: 'ready', i: 0, res: [], end: null, seen: [], setNo: 1, aiCount: 0, setModel: '', lang: PAGE_LANG };
}

/**
 * Resolve a stored question in the current page language. Built-in questions
 * (in a local set or filling an AI set) are stored as snapshot records from
 * the locale they were drawn in, but their id matches byId, so map them back
 * through byId to get the page's translation. AI-written questions keep their
 * text because there is no stored translation for them.
 * @param {object} q - stored question record
 * @returns {object} question in this page's language
 */
function localQuestion(q) {
  return q && q.source !== 'ai' && byId.has(q.id) ? byId.get(q.id) : q;
}

/**
 * Bring a saved AI-written set into the page language. AI text only exists in
 * the language it was requested in, so when an unfinished AI set was saved
 * under another locale, keep the rounds already scored and replace the
 * question still to be played and all later ones with fresh built-in
 * questions in this page's language. A round already in its revealed state is
 * treated as finished: its score is kept and play moves on to the next round
 * (or the score screen), so no old-language AI text stays on screen. Local and
 * daily sets need no rewrite here: localQuestion()/cur() maps their ids to the
 * page language.
 * @param {object} s - valid saved state
 * @returns {object|null} the changed state, or null when nothing needed changing
 */
function localizeStaleAiSet(s) {
  if (s.mode !== 'ai' || s.phase === 'done' || s.lang === PAGE_LANG) return null;
  if (s.phase === 'shown') {
    s.i += 1;
    s.phase = s.i >= PER_DAY ? 'done' : 'guess';
    s.end = null;
  }
  const start = s.i;
  const keep = s.custom.slice(0, start);
  const need = PER_DAY - start;
  if (need > 0) {
    const excludeIds = new Set([...(s.seen || []), ...keep.map((q) => q && q.id)].filter((k) => byId.has(k)));
    const aiKeys = new Set(s.custom.filter((q) => q && q.source === 'ai').map((q) => questionKey(q.q)));
    for (const p of PAIRS) if (aiKeys.has(questionKey(p.q))) excludeIds.add(p.id);
    const ids = freshDeck(PAIRS.map((p) => p.id), excludeIds, need);
    s.custom = keep.concat(ids.map((id) => byId.get(id)));
  }
  s.lang = PAGE_LANG;
  if (!s.custom.some((q) => q && q.source === 'ai')) {
    s.mode = 'local';
    s.aiCount = 0;
  }
  return s;
}

/** Read today's progress from localStorage, or start a fresh daily one. */
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (validState(s)) {
      const localized = localizeStaleAiSet(s);
      if (localized) {
        // Save the replacement questions now so a reload before the next
        // answer keeps the same set instead of drawing another one.
        try {
          localStorage.setItem(KEY, JSON.stringify(localized));
        } catch {}
        return localized;
      }
      return s;
    }
  } catch {}
  return freshState();
}

/** Write today's progress to localStorage; storage errors are ignored. */
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(st));
  } catch {}
}

let st = load();
let timer = 0;
let lastSecond = 0;
let drawn = null; // the comparison whose things are on screen
let setBusy = false; // true while the AI is writing a new set

/** The comparison shown on the current round (built-in record or AI question). */
const cur = () => (st.mode === 'daily' ? byId.get(st.deck[st.i]) : localQuestion(st.custom[st.i]));
/**
 * Sum of the points scored so far in today's set (each round is out of 100,
 * so a full five-round set is out of 500).
 * @returns {number}
 */
const total = () => st.res.reduce((s, r) => s + r.p, 0);

$('#day').textContent = `#${day}`;

/* ------------------------------------------------------------------ *
 * The stage: A's bar and B's bar on one floor. The view zooms out as B
 * grows, so A shrinks rather than B running off the top.
 * ------------------------------------------------------------------ */
const MAX_LOG = 4; // B can be up to 10,000 times A
const MIN_VIEW = 4; // the view always shows at least 4 times A, so small ratios rise
const HEADROOM = 1.15;
const PX_PER_TENFOLD = 110; // how far to drag for ten times bigger

let size = Math.log10(2); // the guess being sized, as a power of ten
let touched = false;
/**
 * The guess as the player sees it: 10^size rounded to two significant
 * figures, so the readout stays tidy ("7", "120") while dragging.
 * @returns {number}
 */
const value = () => sig(10 ** size, 2);

/**
 * Slide a full-height bar up out of its clipped column so its visible height is h.
 * @param {HTMLElement} el - the bar or ghost element
 * @param {number} h - wanted height in pixels
 * @param {number} H - stage height in pixels
 */
function place(el, h, H) {
  el.style.transform = `translateY(${(H - Math.max(4, h)).toFixed(1)}px)`;
}

/**
 * Draw A, B and optionally the dashed "you" ghost on the stage.
 * The view scale is at least MIN_VIEW and always fits both b and ghost.
 * @param {number} b - B's guessed ratio
 * @param {number|null} [ghost] - the guessed ratio to keep as an outline
 */
function draw(b, ghost = null) {
  const H = $('#stage').clientHeight;
  const view = Math.max(MIN_VIEW, b, ghost || 0) * HEADROOM;
  place($('#barA'), H / view, H);
  place($('#barB'), (H * b) / view, H);
  const g = $('#ghost');
  const tag = $('#ghostTag');
  const you = $('#ghostYou');
  g.hidden = ghost == null;
  tag.hidden = ghost == null;
  you.hidden = ghost == null;
  if (ghost != null) {
    const gh = (H * ghost) / view;
    place(g, gh, H);
    const top = `${(H - Math.max(4, gh) - 1).toFixed(1)}px`;
    tag.textContent = `${fmt(ghost)}×`;
    tag.style.top = top;
    you.style.top = top;
  }
}

let lastClick = 0;
/**
 * Set the guess from a power of ten, clamped to 1×–10,000×. Updates the
 * input, ARIA values, the drawn bars and plays a rising click while dragging.
 * @param {number} log - log10 of the guessed ratio
 * @param {{typed?: boolean}} [options] - typed=true keeps the input text as typed
 */
function setSize(log, { typed = false } = {}) {
  if (st.phase !== 'guess') return;
  const before = value();
  size = Math.min(MAX_LOG, Math.max(0, log));
  touched = true;
  const now = value();
  if (!typed) $('#guess').value = fmt(now);
  $('#stage').setAttribute('aria-valuenow', now);
  $('#stage').setAttribute('aria-valuetext', t('play.voice', { n: fmt(now) }));
  draw(now);
  if (now !== before && performance.now() - lastClick > 35) {
    sfx.roll(size / MAX_LOG);
    lastClick = performance.now();
  }
}

/* ------------------------------------------------------------------ *
 * The clock: 20 seconds a question, kept as an end time so reloading
 * doesn't reset it.
 * ------------------------------------------------------------------ */

/** Start (or resume) the per-question countdown. */
function startClock() {
  if (!st.end) {
    st.end = Date.now() + SECONDS * 1000;
    save();
  }
  clearInterval(timer);
  lastSecond = 0;
  timer = setInterval(tick, 100);
  tick();
}

/** One clock step: update the badge, play the last-five-seconds ticks, and call timeUp(). */
function tick() {
  if (st.phase !== 'guess') return clearInterval(timer);
  const left = Math.max(0, st.end - Date.now());
  const s = Math.ceil(left / 1000);
  if (s !== lastSecond) {
    lastSecond = s;
    $('#secs').textContent = s;
    $('#clock').classList.toggle('solid', s <= 5);
    $('#clock').classList.toggle('low', s <= 5);
    if (s <= 5 && s > 0) sfx.tick(s);
  }
  if (left <= 0) timeUp();
}

/** The clock ran out: submit a touched guess, or record a zero-point miss. */
function timeUp() {
  clearInterval(timer);
  if (touched) return submit();
  st.res.push({ g: null, p: 0 });
  reveal();
}

/* ------------------------------------------------------------------ *
 * Rounds
 * ------------------------------------------------------------------ */

/** Begin the current round: reset the bar and touch flag, render, start the clock. */
function begin() {
  st.phase = 'guess';
  st.end = null;
  size = Math.log10(2);
  touched = false;
  render();
  startClock();
  if (matchMedia('(pointer: fine)').matches) $('#guess').focus({ preventScroll: true });
}

/** Submit the typed or dragged guess, score it, and reveal the answer. */
function submit() {
  if (st.phase !== 'guess') return;
  const text = $('#guess').value.trim();
  const typed = parse(text);
  if (text && typed == null) {
    // Invalid text: shake the field and keep the round open.
    const field = $('#field');
    field.classList.remove('shake');
    void field.offsetWidth;
    field.classList.add('shake');
    return;
  }
  if (typed != null && Math.abs(Math.log10(typed) - size) > 1e-9) setSize(Math.log10(typed), { typed: true });
  clearInterval(timer);
  const g = value();
  st.res.push({ g, p: points(g, cur().r) });
  reveal();
}

/** Show the answer for the current round: save, render, fetch crowd data, animate. */
function reveal() {
  st.phase = 'shown';
  st.end = null;
  save();
  render();
  crowd = everyone();
  $('#next').focus({ preventScroll: true });
  roll();
}

/* ------------------------------------------------------------------ *
 * The reveal: B's bar grows (or shrinks) from your guess to the truth,
 * the view zooming to fit both, and your guess stays behind as a dashed
 * outline.
 * ------------------------------------------------------------------ */
let rolling = 0;
let fallback = 0;
/** Text for the true answer: "about 2.8×" when show is set, else "487×". */
const answerText = (x) => `${x.show || fmt(x.r)}×`;

/** Animate B from the guessed ratio to the true ratio, then land(). */
function roll() {
  const x = cur();
  const r = st.res[st.i];
  const from = Math.log10(r.g ?? 1);
  const to = Math.log10(x.r);
  $('#result').classList.remove('landed');
  $('#things').classList.remove('told');
  $('#barB').classList.remove('mine');
  delete $('#barB').dataset.tone;
  draw(10 ** from, r.g);
  $('#answer').textContent = `${fmt(sig(10 ** from, 2))}×`;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return land();
  const ms = 1100;
  const t0 = performance.now();
  let lastText = '';
  let click = 0;
  const step = (now) => {
    const tt = Math.min(1, (now - t0) / ms);
    // Ease in-out cubic for a smooth sweep.
    const eased = tt < 0.5 ? 4 * tt ** 3 : 1 - (-2 * tt + 2) ** 3 / 2;
    const v = 10 ** (from + (to - from) * eased);
    draw(v, r.g);
    const text = `${fmt(sig(v, 2))}×`;
    if (text !== lastText) {
      $('#answer').textContent = text;
      lastText = text;
      if (now - click > 45) {
        sfx.roll(Math.log10(v) / MAX_LOG);
        click = now;
      }
    }
    if (tt < 1) rolling = requestAnimationFrame(step);
    else land();
  };
  rolling = requestAnimationFrame(step);
  // Frames stop in a background tab; land on time anyway.
  fallback = setTimeout(() => rolling && land(), ms + 150);
}

/** Finish the reveal: draw the truth, fill grade/points/miss/explanation, show crowd. */
function land() {
  cancelAnimationFrame(rolling);
  clearTimeout(fallback);
  rolling = 0;
  const x = cur();
  const r = st.res[st.i];
  draw(x.r, r.g);
  $('#answer').textContent = answerText(x);
  $('#result').classList.add('landed');
  $('#things').classList.add('told');
  $('#barB').dataset.tone = grade(r.p).tone;
  showCrowd();
  if (r.g == null) return sfx.buzz();
  sfx.result(r.p);
  if (r.p >= 90) restart($('#card'), 'win');
}

/**
 * Play a one-off CSS animation again, even when its class is already present.
 * @param {HTMLElement} el - animated element
 * @param {string} name - class name to restart
 */
function restart(el, name) {
  el.classList.remove(name);
  void el.offsetWidth;
  el.classList.add(name);
}

/* ------------------------------------------------------------------ *
 * How everyone else guessed
 * ------------------------------------------------------------------ */
let crowd = null;

/**
 * Ask the Worker for the crowd counts for the current round. In development
 * a labelled sample crowd stands in when the Worker is absent; the built
 * site returns null instead.
 * @returns {Promise<{counts: Array<[number, number]>, sample: boolean}|null>}
 */
function everyone() {
  const x = cur();
  const r = st.res[st.i];
  return report(day, x.id, r.g).then(
    (counts) => ({ counts, sample: false }),
    () => (SAMPLE ? { counts: sampleCrowd(x.id, x.r, r.g), sample: true } : null),
  );
}

/**
 * Render the histogram of everyone's guesses and the "closer than X%" line
 * once the crowd data arrives. Stops quietly when the round changed or the
 * guess was a timeout.
 */
async function showCrowd() {
  const i = st.i;
  const found = await crowd;
  if (!found || st.i !== i || st.phase !== 'shown') return;
  const x = cur();
  const r = st.res[i];
  const { counts, sample } = found;
  const players = counts.reduce((s, [, n]) => s + n, 0);
  if (!players) return;
  // Bins over the range people guessed (the middle 96%), the answer and
  // yours, with at least half a power of ten either side of the answer.
  // Each bin is a whole number of buckets, at most 40 bins.
  const centre = Math.log10(x.r);
  const logs = counts.flatMap(([b, n]) => Array(n).fill(b / BUCKETS)).sort((p, q) => p - q);
  const at = (f) => logs[Math.min(logs.length - 1, Math.floor(f * logs.length))];
  const mine = r.g == null ? centre : Math.log10(r.g);
  const lo = Math.floor(Math.max(0, Math.min(at(0.02), centre - 0.5, mine) - 0.1) * BUCKETS);
  const hi = Math.ceil(Math.min(MAX_LOG, Math.max(at(0.98), centre + 0.5, mine) + 0.1) * BUCKETS);
  const per = Math.max(2, Math.ceil((hi - lo) / 40));
  const n = Math.ceil((hi - lo) / per);
  const binOf = (bucket) => Math.min(n - 1, Math.max(0, Math.floor((bucket - lo) / per)));
  const bins = Array.from({ length: n }, () => 0);
  for (const [b, c] of counts) bins[binOf(b)] += c;
  const tallest = Math.max(...bins);
  const yours = r.g == null ? -1 : binOf(Math.round(mine * BUCKETS));
  $('#bins').innerHTML =
    bins
      .map((c, k) => {
        const mid = (lo + (k + 0.5) * per) / BUCKETS;
        const tone = grade(points(10 ** mid, x.r)).tone;
        const h = c ? Math.max(8, (c / tallest) * 100) : 0;
        return `<i data-tone="${tone}"${k === yours ? ' class="you"' : ''} style="--h:${h.toFixed(1)}%;--k:${k}"></i>`;
      })
      .join('') + `<b class="truth" style="--x:${(((centre * BUCKETS - lo) / (n * per)) * 100).toFixed(2)}%"></b>`;
  const countText = players.toLocaleString(document.documentElement.lang || 'en');
  let line = t(players === 1 ? 'crowd.playersOne' : 'crowd.playersMany', { n: countText });
  if (r.g != null) {
    const { worse, others } = standing(counts, r.g, x.r);
    if (others >= 5) {
      const pct = Math.round((100 * worse) / others);
      line = t('crowd.closer', { pct, n: others.toLocaleString(document.documentElement.lang || 'en') });
    }
  }
  $('#standing').innerHTML = line + (sample ? `<small>${esc(t('crowd.sample'))}</small>` : '');
  $('#crowd').hidden = false;
  restart($('#crowd'), 'in');
}

/**
 * Comparison keys for the current set, used to avoid repeats: built-in
 * questions use their id, AI questions use their normalized text key.
 * @param {Array<object>} [questions] - defaults to the current set
 * @returns {Array<string>}
 */
function setKeys(questions) {
  if (questions) return questions.map((q) => (q.source === 'ai' ? questionKey(q.q) : q.id));
  const list = st.mode === 'daily' ? st.deck.map((id) => byId.get(id)) : st.custom;
  return (list || []).filter(Boolean).map((q) => (q.source === 'ai' ? questionKey(q.q) : q.id));
}

/**
 * Turn the stored seen keys into readable question texts for the AI prompt,
 * so the model avoids repeating what was already played.
 * @param {Iterable<string>} seenKeys
 * @returns {Array<string>}
 */
function seenTexts(seenKeys) {
  const out = [];
  for (const k of seenKeys) {
    if (byId.has(k)) out.push(byId.get(k).q);
    else if (k) out.push(k);
  }
  return out;
}

/** Advance to the next round, or finish the set and show the score screen. */
function next() {
  // Enter during the reveal finishes it, so a quick double press can't skip it.
  if (rolling) return land();
  st.i++;
  if (st.i >= PER_DAY) {
    st.phase = 'done';
    // Remember everything played so the next fresh set never repeats it.
    st.seen = [...new Set([...(st.seen || []), ...setKeys()])].slice(-120);
    save();
    render();
    sfx.finish(total());
  } else begin();
}

/* ------------------------------------------------------------------ *
 * Fresh questions for every retry / continue beyond the initial set
 * ------------------------------------------------------------------ */

/**
 * Start a brand-new set of five questions. Every call generates fresh
 * questions: when an AI endpoint is configured, the model writes them (with
 * validation and retries); otherwise the local pool supplies unseen
 * comparisons. If the AI returns only some valid questions, the local pool
 * fills the rest. The set starts on its first round right away.
 */
async function newSet() {
  if (setBusy) return;
  setBusy = true;
  renderDone();

  // Everything already played (plus the set just finished) is off limits.
  const seen = new Set([...(st.seen || []), ...setKeys()]);
  const model = S.cfg.model;
  let questions = [];
  let aiCount = 0;

  if (cfgReady(S.cfg)) {
    toast(t('note.asking', { model }));
    try {
      const res = await requestQuestions(S.cfg, {
        count: PER_DAY,
        exclude: seenTexts(seen),
        langName: languageName(document.documentElement.lang),
        icons: ICONS,
        t,
      });
      aiCount = Math.min(res.length, PER_DAY);
      questions = res.slice(0, PER_DAY);
    } catch (err) {
      toast(t('toast.newSetFail') + ' (' + describeFetchError(err, t) + ')');
    }
  }

  // Fill any gap from the local pool, avoiding built-in ids already played
  // and any question text the model just produced.
  if (questions.length < PER_DAY) {
    const excludeIds = new Set([...seen].filter((k) => byId.has(k)));
    // Also skip the built-in question whose text matches an AI question.
    const aiKeys = new Set(questions.map((q) => questionKey(q.q)));
    for (const p of PAIRS) if (aiKeys.has(questionKey(p.q))) excludeIds.add(p.id);
    const ids = freshDeck(PAIRS.map((p) => p.id), excludeIds, PER_DAY - questions.length);
    for (const id of ids) questions.push(byId.get(id));
  }

  // Build the new state: custom set with all five questions saved, so a
  // reload continues the same set mid-way.
  st.mode = aiCount > 0 ? 'ai' : 'local';
  st.deck = [];
  st.custom = questions.slice(0, PER_DAY);
  st.aiCount = aiCount;
  st.setModel = model;
  st.lang = PAGE_LANG;
  st.i = 0;
  st.res = [];
  st.end = null;
  st.setNo = (st.setNo || 1) + 1;
  st.seen = [...seen].slice(-120);
  setBusy = false;
  save();

  if (aiCount >= PER_DAY) toast(t('toast.newSetAI', { model }));
  else if (aiCount > 0) toast(t('toast.newSetPartial', { n: aiCount }));
  else toast(t('toast.newSetLocal'));

  render();
  begin();
}

/* ------------------------------------------------------------------ *
 * Drawing
 * ------------------------------------------------------------------ */

/**
 * Fill one side of the "things" row: name, value and Lucide icon.
 * @param {'A'|'B'} side - which thing to fill
 * @param {{name: string, value: string, icon: string}} t - thing record
 */
function thing(side, th) {
  $(`#name${side}`).textContent = th.name;
  $(`#val${side}`).textContent = th.value || '';
  $(`#art${side} .glyph`).replaceChildren(glyph(th.icon));
  restart($(`#art${side}`), 'enter');
}

/** Update the done screen's score, buttons, AI label and countdown. */
function renderDone() {
  $('#total').textContent = total();
  $('#copy').innerHTML = `${icon('copy')}${esc(t('done.copy'))}`;
  $('#newSet').textContent = setBusy ? t('done.newSetBusy') : t('done.newSet');
  $('#newSet').disabled = setBusy;
  $('#setBy').textContent =
    st.mode === 'daily'
      ? t('done.dailyNote')
      : st.aiCount > 0
        ? t('done.aiBy', { model: st.setModel || 'AI' })
        : t('done.localBy');
  $('#share').hidden = true;
}

/** Re-render every screen region (marks, ready, play, done, labels) from st. */
function render() {
  const { phase } = st;
  $('#marks').innerHTML = Array.from({ length: PER_DAY }, (_, k) => {
    const r = st.res[k];
    if (r) return `<i data-tone="${grade(r.p).tone}"></i>`;
    return `<i${k === st.i && phase === 'guess' ? ' class="now"' : ''}></i>`;
  }).join('');
  $('#ready').hidden = phase !== 'ready';
  $('#play').hidden = phase !== 'guess' && phase !== 'shown';
  $('#done').hidden = phase !== 'done';
  $('#clock').hidden = phase !== 'guess';
  $('#card').classList.toggle('shown', phase === 'shown');

  if (phase === 'guess' || phase === 'shown') {
    const x = cur();
    if (drawn !== x.id) {
      drawn = x.id;
      thing('A', x.a);
      thing('B', x.b);
    }
    $('#q').textContent = x.q;
    const shown = phase === 'shown';
    $('#form').hidden = shown;
    $('#result').hidden = !shown;
    $('#how').hidden = !shown || !x.how;
    $('#next').hidden = !shown;
    $('#stage').classList.toggle('live', !shown);
    $('#things').classList.toggle('told', shown);
    $('#crowd').hidden = true;
    if (shown) {
      const r = st.res[st.i];
      const g = grade(r.p);
      draw(x.r, r.g);
      $('#barB').classList.remove('mine');
      $('#barB').dataset.tone = g.tone;
      $('#answer').textContent = answerText(x);
      $('#result').classList.add('landed');
      $('#grade').textContent = r.g == null ? t('play.timeUp') : t('grade.' + g.tone);
      $('#grade').dataset.tone = g.tone;
      const mp = r.g == null ? null : missParts(r.g, x.r);
      const miss = mp ? `${fmt(mp.off, 2)}× ${t(mp.dir === 'high' ? 'miss.high' : 'miss.low')}` : '';
      $('#miss').textContent = miss;
      $('#miss').hidden = !miss;
      $('#pts').textContent = `+${r.p}`;
      $('#pts').dataset.tone = g.tone;
      $('#howText').textContent = x.how || '';
      $('#src').hidden = !x.url;
      if (x.url) $('#src').href = x.url;
      $('#next').textContent = st.i === PER_DAY - 1 ? t('play.score') : t('play.next');
    } else {
      $('#barB').classList.add('mine');
      delete $('#barB').dataset.tone;
      $('#guess').value = fmt(value());
      $('#stage').setAttribute('aria-valuenow', value());
      draw(value());
    }
  }

  if (phase === 'done') {
    renderDone();
    countdown();
  }
}

/** Tick the "next daily set" countdown once a second; reload at midnight. */
function countdown() {
  if (st.phase !== 'done') return;
  const ms = msUntilTomorrow();
  if (ms < 1000 || dayNumber() !== day) return location.reload();
  const tt = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, '0');
  $('#wait').textContent = `${two(Math.floor(tt / 3600))}:${two(Math.floor(tt / 60) % 60)}:${two(tt % 60)}`;
  setTimeout(countdown, 1000 - (Date.now() % 1000));
}

/** Draw the speaker button in its current muted/unmuted state. */
function drawMute() {
  const m = isMuted();
  $('#mute').innerHTML = icon(m ? 'muted' : 'volume');
  const label = t(m ? 'play.unmute' : 'play.mute');
  $('#mute').setAttribute('aria-label', label);
  $('#mute').title = label;
}

/** Refresh AI labels and header buttons to match modelReady(). */
function syncAiLabels() {
  const ready = cfgReady(S.cfg);
  const name = ready ? String(S.cfg.model || 'AI') : t('status.local');
  $('#statusText').textContent = name;
  $('#statusPill').classList.toggle('on', ready);
  $('#statusPill').hidden = !ready;
  $('#settingsBtn').hidden = !ready;
  $('#connectBtn').hidden = ready;
  $('#aiBadge').textContent = ready ? t('ai.badgeModel') : t('ai.badgeLocal');
  $('#aiLine').textContent = ready ? t('ai.lineModel', { name }) : t('ai.lineLocal');
}

/* ------------------------------------------------------------------ *
 * Toast
 * ------------------------------------------------------------------ */
let toastTimer = null;

/** Show a transient toast message, replacing any currently shown one. */
function toast(msg, ms) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms || 2600);
}

/* ------------------------------------------------------------------ *
 * AI settings sheet
 * ------------------------------------------------------------------ */

/** Populate the settings form from S.cfg and show the sheet. */
function openSettings() {
  $('#cfgUrl').value = S.cfg.baseUrl || '';
  $('#cfgKey').value = S.cfg.apiKey || '';
  $('#cfgModel').value = S.cfg.model || '';
  $('#cfgTemp').value = String(S.cfg.temperature);
  $('#cfgTempVal').textContent = Number(S.cfg.temperature).toFixed(2);
  $('#cfgResolved').textContent = resolveEndpoint(S.cfg.baseUrl) || '—';
  $('#testResult').textContent = '';
  $('#testResult').className = 'testResult';
  $('#modelChips').hidden = true;
  $('#modelChips').innerHTML = '';
  $('#cfgKey').type = 'password';
  $('#toggleKey').textContent = t('settings.show');
  $('#settingsSheet').hidden = false;
  $('#cfgUrl').focus();
}

/** Hide the AI settings sheet. */
function closeSettings() {
  $('#settingsSheet').hidden = true;
}

/** Read the settings form into S.cfg, save it, refresh labels and close the sheet. */
function saveSettings() {
  S.cfg = {
    baseUrl: $('#cfgUrl').value.trim() || DEFAULT_CFG.baseUrl,
    apiKey: $('#cfgKey').value,
    model: $('#cfgModel').value.trim() || DEFAULT_CFG.model,
    temperature: Number($('#cfgTemp').value),
  };
  saveCfg();
  syncAiLabels();
  closeSettings();
  toast(cfgReady(S.cfg) ? t('toast.savedAI', { model: S.cfg.model }) : t('toast.savedLocal'));
}

/**
 * Ping the endpoint with a trivial "ready" request and report the outcome
 * in the sheet. Swaps S.cfg for the form values briefly and restores it.
 */
async function testConnection() {
  const btn = $('#testConn');
  const out = $('#testResult');
  const cfg = {
    baseUrl: $('#cfgUrl').value.trim(),
    apiKey: $('#cfgKey').value,
    model: $('#cfgModel').value.trim(),
    temperature: 0.2,
  };
  if (!cfg.baseUrl || !cfg.model) {
    out.textContent = t('settings.testNeedBoth');
    out.className = 'testResult bad';
    return;
  }
  const prev = Object.assign({}, S.cfg);
  S.cfg = cfg;
  btn.disabled = true;
  out.textContent = t('settings.testing');
  out.className = 'testResult';
  try {
    await chat([{ role: 'user', content: 'Reply with the single word: ready' }], cfg, { maxTokens: 12, temperature: 0, t });
    out.textContent = t('settings.connected');
    out.className = 'testResult ok';
  } catch (err) {
    out.textContent = describeFetchError(err, t);
    out.className = 'testResult bad';
  } finally {
    S.cfg = prev;
    btn.disabled = false;
  }
}

/** Fetch /models from the endpoint and show up to 60 ids as clickable chips. */
async function fetchModels() {
  const btn = $('#fetchModels');
  const box = $('#modelChips');
  btn.disabled = true;
  try {
    const res = await fetch(modelsEndpoint($('#cfgUrl').value.trim()), { headers: authHeaders({ apiKey: $('#cfgKey').value }) });
    if (!res.ok) throw new Error(t('err.requestFailed', { status: res.status }));
    const data = await res.json();
    const ids = (data && data.data ? data.data : []).map((m) => m && m.id).filter(Boolean).slice(0, 60);
    if (!ids.length) {
      toast(t('toast.noModels'));
      return;
    }
    box.innerHTML = ids.map((id) => `<button type="button" data-model="${esc(id)}">${esc(id)}</button>`).join('');
    box.hidden = false;
    $$('#modelChips button').forEach((b) => {
      b.onclick = () => {
        $('#cfgModel').value = b.dataset.model;
      };
    });
  } catch (err) {
    toast(describeFetchError(err, t));
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ *
 * Wiring & boot
 * ------------------------------------------------------------------ */

/** Bind all game, sheet, language, share and contact handlers. */
function wire() {
  // AI settings open from the header button, connect button, status pill and card link.
  $('#settingsBtn').onclick = openSettings;
  $('#connectBtn').onclick = openSettings;
  $('#statusPill').onclick = openSettings;
  $('#aiSettingsBtn').onclick = openSettings;

  $('#start').onclick = begin;
  $('#form').addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  $('#guess').addEventListener('input', (e) => {
    const n = parse(e.target.value);
    if (n != null) setSize(Math.log10(n), { typed: true });
  });

  // Drag anywhere on the stage: up to grow B, down to shrink it.
  let drag = null;
  const stage = $('#stage');
  stage.addEventListener('pointerdown', (e) => {
    if (st.phase !== 'guess') return;
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('dragging');
    drag = { y: e.clientY, size };
  });
  stage.addEventListener('pointermove', (e) => {
    if (drag) setSize(drag.size + (drag.y - e.clientY) / PX_PER_TENFOLD);
  });
  const drop = () => {
    drag = null;
    stage.classList.remove('dragging');
  };
  stage.addEventListener('pointerup', drop);
  stage.addEventListener('pointercancel', drop);

  // Arrow keys size it too: on the stage any arrow, in the field up and down.
  const nudge = (e) => {
    if (st.phase !== 'guess') return;
    const keys =
      e.target.id === 'guess'
        ? { ArrowUp: 1, ArrowDown: -1 }
        : { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 };
    const step = keys[e.key];
    if (!step) return;
    e.preventDefault();
    setSize(size + step * 0.025 * (e.shiftKey ? 4 : 1));
  };
  stage.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') return submit();
    nudge(e);
  });
  $('#guess').addEventListener('keydown', nudge);

  $('#next').addEventListener('click', next);
  $('#newSet').addEventListener('click', newSet);
  $('#mute').addEventListener('click', () => {
    setMuted(!isMuted());
    drawMute();
  });
  $('#copy').addEventListener('click', async () => {
    const host = location.hostname;
    const link = /(^|\.)freebuff\.(site|app|com)$/.test(host) ? location.origin : '';
    const text = shareText(day, st.res, link);
    try {
      await navigator.clipboard.writeText(text);
      $('#copy').innerHTML = `${icon('check')}${esc(t('done.copied'))}`;
    } catch {
      const box = $('#share');
      box.value = text;
      box.hidden = false;
      box.select();
    }
  });
  addEventListener('resize', () => {
    if (st.phase === 'guess') draw(value());
    else if (st.phase === 'shown' && !rolling) draw(cur().r, st.res[st.i].g);
  });

  // Global unlock for Web Audio on the first pointer or key press.
  document.addEventListener('pointerdown', unlock, { capture: true });
  document.addEventListener('keydown', unlock, { capture: true });

  // Settings sheet form controls.
  $$('[data-close-settings]').forEach((b) => {
    b.onclick = closeSettings;
  });
  $('#settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveSettings();
  });
  $('#toggleKey').onclick = () => {
    const k = $('#cfgKey');
    k.type = k.type === 'password' ? 'text' : 'password';
    $('#toggleKey').textContent = k.type === 'password' ? t('settings.show') : t('settings.hide');
  };
  $('#cfgTemp').oninput = () => {
    $('#cfgTempVal').textContent = Number($('#cfgTemp').value).toFixed(2);
  };
  $('#cfgUrl').oninput = () => {
    $('#cfgResolved').textContent = resolveEndpoint($('#cfgUrl').value) || '—';
  };
  $('#testConn').onclick = testConnection;
  $('#fetchModels').onclick = fetchModels;

  /* ---------- Language selector ---------- */
  // Each language is a separate static HTML page; picking one navigates to it.
  const langSelect = document.getElementById('langSelect');
  if (langSelect) {
    const langBtn = langSelect.querySelector('.lang-btn');
    const langMenu = langSelect.querySelector('.lang-menu');
    const langItems = [...langMenu.querySelectorAll('li')];
    const langFull = langBtn.querySelector('.lang-full');
    const langCode = langBtn.querySelector('.lang-code');
    const curLang = document.documentElement.dataset.lang || 'en';
    /** Highlight the item matching the current page language. */
    const markLang = () => {
      langItems.forEach((li) => {
        const on = li.dataset.lang === curLang;
        li.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) {
          langFull.textContent = li.dataset.full;
          langCode.textContent = li.dataset.code;
        }
      });
    };
    /** Close the language menu and reset aria-expanded. */
    const closeLang = () => {
      langMenu.hidden = true;
      langBtn.setAttribute('aria-expanded', 'false');
    };
    markLang();
    langBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = langMenu.hidden;
      langMenu.hidden = !open;
      langBtn.setAttribute('aria-expanded', String(open));
    });
    langItems.forEach((li) => li.addEventListener('click', () => { location.href = li.dataset.value; }));
    document.addEventListener('click', (e) => {
      if (!langSelect.contains(e.target)) closeLang();
    });
  }

  /* ---------- Share (header + footer) ---------- */
  /**
   * Share the page via navigator.share, falling back to copying the URL to
   * the clipboard (with a toast). User-cancelled shares are ignored.
   */
  const sharePage = async () => {
    const data = { title: document.title, url: location.href };
    try {
      if (navigator.share) await navigator.share(data);
      else {
        await navigator.clipboard.writeText(location.href);
        toast(t('nav.copied'));
      }
    } catch {}
  };
  const shareBtn = document.getElementById('shareBtn');
  if (shareBtn) shareBtn.addEventListener('click', sharePage);
  const footShare = document.getElementById('footShare');
  if (footShare) footShare.addEventListener('click', sharePage);

  /* ---------- Contact dialog ---------- */
  const contactSheet = document.getElementById('contactSheet');
  const contactForm = document.getElementById('contactForm');
  const contactStatus = document.getElementById('contactStatus');
  const cfSend = document.getElementById('cfSend');
  /** Hide the contact dialog. */
  const closeContact = () => {
    if (contactSheet) contactSheet.hidden = true;
  };
  document.querySelectorAll('[data-contact-open]').forEach((btn) =>
    btn.addEventListener('click', () => {
      if (!contactSheet) return;
      contactStatus.hidden = true;
      contactStatus.textContent = '';
      contactStatus.className = 'cStatus';
      contactSheet.hidden = false;
      const n = document.getElementById('cfName');
      if (n) n.focus();
    }),
  );
  document.querySelectorAll('[data-close-contact]').forEach((el) => el.addEventListener('click', closeContact));

  // Escape closes the open sheet (settings, contact, language menu).
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (contactSheet && !contactSheet.hidden) closeContact();
    else if (!$('#settingsSheet').hidden) closeSettings();
    else {
      const menu = document.querySelector('#langSelect .lang-menu');
      if (menu && !menu.hidden) {
        menu.hidden = true;
        document.querySelector('#langSelect .lang-btn')?.setAttribute('aria-expanded', 'false');
      }
    }
  });

  if (contactForm) {
    contactForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (cfSend.disabled) return;
      /** Show a validation/success message in the contact sheet status area. */
      const showStatus = (msg, ok) => {
        contactStatus.hidden = false;
        contactStatus.textContent = msg;
        contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
      };
      const name = document.getElementById('cfName').value.trim();
      const email = document.getElementById('cfEmail').value.trim();
      const message = document.getElementById('cfMessage').value.trim();
      if (!name) return showStatus(t('contact.errName'), false);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showStatus(t('contact.errEmail'), false);
      if (message.length < 10) return showStatus(t('contact.errMessage'), false);
      cfSend.disabled = true;
      const sendLabel = cfSend.querySelector('span');
      const oldLabel = sendLabel ? sendLabel.textContent : '';
      if (sendLabel) sendLabel.textContent = t('contact.sending');
      try {
        // Same shared contact endpoint as the other -ai tools.
        const body = new URLSearchParams({
          name,
          email,
          message,
          website: document.querySelector('#contactForm [name="website"]').value || '',
        });
        const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body,
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          contactForm.reset();
          showStatus(t('contact.success'), true);
          setTimeout(closeContact, 2200);
        } else showStatus(t('contact.error'), false);
      } catch {
        showStatus(t('contact.error'), false);
      } finally {
        cfSend.disabled = false;
        if (sendLabel) sendLabel.textContent = oldLabel;
      }
    });
  }
}

// The first screen's pictures (worked example and three rule icons).
for (const el of document.querySelectorAll('#ready [data-icon]')) {
  el.append(glyph(el.dataset.icon, el.classList.contains('art') ? 22 : 18));
}

loadCfg();
syncAiLabels();
wire();
drawMute();
render();
if (st.phase === 'guess') {
  if (st.end && Date.now() >= st.end) timeUp();
  else startClock();
} else if (st.phase === 'shown') {
  crowd = everyone();
  showCrowd();
}
