import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { PAIRS } from '../src/lib/pairs.js';
import { localizePairs, readPairOverrides } from '../src/lib/pairs-localize.js';

const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/data/pairs');
const LOCALES = readdirSync(dataDir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -5));

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

describe('localized pair pools', () => {
  test('every non-English locale covers every pair with complete fields', () => {
    assert.deepEqual(
      [...LOCALES].sort(),
      ['ar', 'es', 'fr', 'hi', 'id', 'ja', 'ko', 'pt', 'ru', 'vn', 'zh'],
    );
    for (const lang of LOCALES) {
      const table = JSON.parse(readFileSync(path.join(dataDir, `${lang}.json`), 'utf8'));
      assert.deepEqual(
        Object.keys(table).sort(),
        PAIRS.map((p) => p.id).sort(),
        `${lang}: pair ids must match pairs.js`,
      );
      for (const p of PAIRS) {
        const o = table[p.id];
        assert.ok(nonEmpty(o.q), `${lang}.${p.id}.q`);
        assert.ok(nonEmpty(o.how), `${lang}.${p.id}.how`);
        for (const side of ['a', 'b']) {
          assert.ok(nonEmpty(o[side] && o[side].name), `${lang}.${p.id}.${side}.name`);
          assert.ok(nonEmpty(o[side] && o[side].value), `${lang}.${p.id}.${side}.value`);
        }
        assert.equal('show' in o, 'show' in p, `${lang}.${p.id}.show presence`);
        if ('show' in p) assert.ok(nonEmpty(o.show), `${lang}.${p.id}.show`);
      }
    }
  });

  test('localizePairs merges translated text and keeps icons, ratios and sources', () => {
    const table = {
      coffee: {
        q: 'Q',
        a: { name: 'A', value: '1' },
        b: { name: 'B', value: '2' },
        how: 'H',
        show: 'S',
      },
    };
    const out = localizePairs(PAIRS, table);
    const base = PAIRS.find((p) => p.id === 'coffee');
    const coffee = out.find((p) => p.id === 'coffee');
    assert.equal(out.length, PAIRS.length);
    assert.equal(coffee.q, 'Q');
    assert.equal(coffee.how, 'H');
    assert.equal(coffee.show, 'S');
    assert.deepEqual(coffee.a, { ...base.a, name: 'A', value: '1' });
    assert.deepEqual(coffee.b, { ...base.b, name: 'B', value: '2' });
    assert.equal(coffee.r, base.r);
    assert.equal(coffee.url, base.url);
    const pyramid = out.find((p) => p.id === 'pyramid');
    assert.equal(pyramid, PAIRS.find((p) => p.id === 'pyramid'));
    assert.equal(localizePairs(PAIRS, null), PAIRS);
  });

  test('localizePairs falls back per field and keeps the English show if none is translated', () => {
    const base = PAIRS.find((p) => p.id === 'coffee');
    const out = localizePairs(PAIRS, {
      coffee: { q: 'Q', a: { name: 'A' }, b: {}, how: '' },
    });
    const coffee = out.find((p) => p.id === 'coffee');
    assert.equal(coffee.q, 'Q');
    assert.equal(coffee.a.name, 'A');
    assert.equal(coffee.a.value, base.a.value);
    assert.equal(coffee.b.name, base.b.name);
    assert.equal(coffee.b.value, base.b.value);
    assert.equal(coffee.how, base.how);
    assert.equal(coffee.show, base.show);
  });

  test('readPairOverrides parses the embedded JSON and tolerates missing or bad data', () => {
    const doc = (text) => ({
      getElementById: (id) => (id === 'pairOverrides' && text != null ? { textContent: text } : null),
    });
    assert.deepEqual(readPairOverrides(doc('{"coffee":{"q":"Q"}}')), { coffee: { q: 'Q' } });
    assert.equal(readPairOverrides(doc('')), null);
    assert.equal(readPairOverrides(doc('not json')), null);
    assert.equal(readPairOverrides(doc(null)), null);
  });
});
