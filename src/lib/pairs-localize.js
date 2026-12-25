/*
 * Client-side helpers for localized built-in comparisons.
 *
 * src/lib/pairs.js holds the canonical English pool. Astro embeds only the
 * current page locale's translations as a JSON script tag (#pairOverrides,
 * built from src/data/pairs/<lang>.json by src/lib/pairs-i18n.js), and app.js
 * merges them over the English pool before building the daily deck. Keeping
 * the JSON out of this module means the client bundle only carries the one
 * locale that is actually on the page.
 */

/**
 * Read the current page's embedded pair translations.
 * @param {Document} [doc] - document to query (defaults to the global document)
 * @returns {Object<string, object>|null} translations keyed by pair id, or null when absent/invalid
 */
export function readPairOverrides(doc = document) {
  const el = doc.getElementById('pairOverrides');
  if (!el || !el.textContent.trim()) return null;
  try {
    return JSON.parse(el.textContent);
  } catch {
    return null;
  }
}

/**
 * Merge translated fields over the English pool. Missing entries or fields
 * fall back to the English text so the game never shows a blank question.
 * @param {Array<object>} pairs - canonical English pairs
 * @param {Object<string, object>|null} overrides - translations keyed by pair id
 * @returns {Array<object>} pairs in the page language (same order as input)
 */
export function localizePairs(pairs, overrides) {
  if (!overrides) return pairs;
  return pairs.map((p) => {
    const o = overrides[p.id];
    if (!o) return p;
    const out = {
      ...p,
      q: o.q || p.q,
      a: { ...p.a, name: (o.a && o.a.name) || p.a.name, value: (o.a && o.a.value) || p.a.value },
      b: { ...p.b, name: (o.b && o.b.name) || p.b.name, value: (o.b && o.b.value) || p.b.value },
      how: o.how || p.how,
    };
    if (p.show != null && o.show) out.show = o.show;
    return out;
  });
}
