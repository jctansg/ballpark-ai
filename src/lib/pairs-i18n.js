/*
 * Localized built-in comparison pools, keyed by locale code.
 *
 * src/lib/pairs.js is the canonical English pool; each JSON file in
 * src/data/pairs/ translates one locale's question text, side names/values,
 * explanation and display answer, keyed by pair id. Ballpark.astro imports
 * pairOverridesFor(lang) at build time, embeds only that locale's table in the
 * page as #pairOverrides, and app.js merges it at runtime with
 * localizePairs() from pairs-localize.js.
 */

import zh from '../data/pairs/zh.json';
import hi from '../data/pairs/hi.json';
import es from '../data/pairs/es.json';
import fr from '../data/pairs/fr.json';
import id from '../data/pairs/id.json';
import pt from '../data/pairs/pt.json';
import ru from '../data/pairs/ru.json';
import ar from '../data/pairs/ar.json';
import ja from '../data/pairs/ja.json';
import ko from '../data/pairs/ko.json';
import vn from '../data/pairs/vn.json';

const OVERRIDES = { zh, hi, es, fr, id, pt, ru, ar, ja, ko, vn };

/**
 * Return the comparison translations for one locale.
 * @param {string} lang - internal language code from locales.js (e.g. 'zh', 'vn')
 * @returns {Object<string, object>|null} pair overrides keyed by pair id, or null for English/unknown
 */
export function pairOverridesFor(lang) {
  return OVERRIDES[lang] || null;
}
