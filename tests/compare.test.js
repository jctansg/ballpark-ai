import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { BUCKETS, bucketOf, sampleCrowd, standing } from '../src/lib/crowd.js';
import { EPOCH, dayNumber } from '../src/lib/game.js';
import { ICONS } from '../src/lib/icons.js';
import { PAIRS } from '../src/lib/pairs.js';
import { check, guesses, utcDay } from '../worker/index.js';

describe('the comparisons', () => {
  test('ids are unique and every one is complete', () => {
    const ids = PAIRS.map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const x of PAIRS) {
      assert.match(x.id, /^[a-z0-9]{1,24}$/);
      assert.equal(x.q.endsWith('?'), true);
      assert.ok(x.r > 1.5 && x.r <= 10_000);
      assert.ok(x.how.length > 10);
      assert.match(x.url, /^https:\/\//);
      for (const side of [x.a, x.b]) {
        assert.ok(side.name.length > 0);
        assert.ok(side.value.length > 0);
        assert.ok(ICONS[side.icon]);
      }
    }
  });

  test('no picture repeats within a day, so the two sides never look alike', () => {
    for (let d = 0; d * 5 < PAIRS.length; d++) {
      const icons = PAIRS.slice(d * 5, d * 5 + 5).flatMap((x) => [x.a.icon, x.b.icon]);
      assert.deepEqual(icons.filter((x, i) => icons.indexOf(x) !== i), []);
    }
  });

  test('every icon is used', () => {
    const used = new Set(PAIRS.flatMap((x) => [x.a.icon, x.b.icon]));
    assert.deepEqual(Object.keys(ICONS).filter((k) => !used.has(k)), []);
  });
});

describe('everyone’s guesses', () => {
  test('a guess lands in the bucket a twentieth of a power of ten wide', () => {
    assert.equal(BUCKETS, 20);
    assert.equal(bucketOf(1), 0);
    assert.equal(bucketOf(10), 20);
    assert.equal(bucketOf(30), 30);
  });

  test('counts the other players further from the answer than you', () => {
    // Answer 100 (bucket 40). You guessed 100; others at 10, 30 and 100 (a tie).
    const counts = [
      [20, 2],
      [30, 1],
      [40, 2],
    ];
    assert.deepEqual(standing(counts, 100, 100), { worse: 3, others: 4 });
    // Guessing 30 beats only the two at 10.
    assert.deepEqual(standing(counts, 30, 100), { worse: 2, others: 4 });
  });

  test('the sample crowd is the same every time, inside 1× to 10,000×, and includes you', () => {
    const one = sampleCrowd('burj', 487, 300);
    assert.deepEqual(sampleCrowd('burj', 487, 300), one);
    assert.equal(one.every(([b]) => b >= 0 && b <= 4 * BUCKETS), true);
    const players = one.reduce((s, [, n]) => s + n, 0);
    assert.ok(players > 100);
    const without = sampleCrowd('burj', 487, null).reduce((s, [, n]) => s + n, 0);
    assert.equal(players - without, 1);
  });
});

describe('the worker', () => {
  const now = Date.UTC(2026, 11, 20, 12);
  const player = 'a'.repeat(32);

  test('counts days from the same day 1 as the page', () => {
    assert.deepEqual(EPOCH, [2026, 12, 11]);
    assert.equal(utcDay(Date.UTC(2026, 11, 11, 0, 1)), 1);
    assert.equal(utcDay(now), dayNumber(new Date(2026, 11, 20, 12)));
  });

  test('accepts a sensible guess and refuses the rest', () => {
    assert.deepEqual(check({ day: 10, id: 'burj', guess: 100, player }, now), { day: 10, id: 'burj', player, bucket: 40 });
    assert.equal(check({ day: 10, id: 'burj', guess: null, player }, now)?.bucket, null);
    for (const bad of [
      null,
      { day: 3, id: 'burj', guess: 100, player }, // not today
      { day: 10, id: 'Burj!', guess: 100, player },
      { day: 10, id: 'burj', guess: 0.5, player },
      { day: 10, id: 'burj', guess: 20_000, player },
      { day: 10, id: 'burj', guess: '100', player },
      { day: 10, id: 'burj', guess: 100, player: 'short' },
    ]) {
      assert.equal(check(bad, now), null);
    }
  });

  test('accepts an AI question id (short lowercase base-36 hash)', () => {
    const ai = check({ day: 10, id: 'ai1x2y3z4', guess: 12, player }, now);
    assert.ok(ai);
    assert.equal(ai.bucket, 22);
  });

  /** Minimal in-memory D1 stand-in for the two queries the worker runs. */
  function fakeDb() {
    const rows = [];
    return {
      rows,
      prepare(sql) {
        let args = [];
        const statement = {
          bind: (...values) => ((args = values), statement),
          async run() {
            if (sql.startsWith('INSERT') && !rows.some((r) => r[0] === args[0] && r[1] === args[1] && r[2] === args[2])) rows.push(args);
            return {};
          },
          async all() {
            const counts = new Map();
            for (const [day, id, , bucket] of rows) if (day === args[0] && id === args[1]) counts.set(bucket, (counts.get(bucket) || 0) + 1);
            return { results: [...counts].map(([bucket, n]) => ({ bucket, n })) };
          },
        };
        return statement;
      },
    };
  }
  const post = (body, origin = 'https://ballpark.freebuff.site') =>
    new Request('https://ballpark.freebuff.site/api/guess', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    });

  test('keeps one guess per player and answers with everyone’s counts', async () => {
    const DB = fakeDb();
    const ask = async (body) => (await guesses(post(body), { DB }, now)).json();
    await ask({ day: 10, id: 'burj', guess: 100, player });
    await ask({ day: 10, id: 'burj', guess: 9000, player }); // a second try is ignored
    const reply = await ask({ day: 10, id: 'burj', guess: 500, player: 'b'.repeat(32) });
    assert.deepEqual(reply.counts.sort(), [
      [40, 1],
      [54, 1],
    ]);
    assert.equal((await ask({ day: 10, id: 'burj', guess: null, player: 'c'.repeat(32) })).counts.length, 2);
    assert.equal(DB.rows.length, 2);
  });

  test('refuses other sites, and says so when there is no database', async () => {
    assert.equal((await guesses(post({ day: 10, id: 'burj', guess: 100, player }, 'https://evil.example'), { DB: fakeDb() }, now)).status, 403);
    assert.equal((await guesses(post({ day: 10, id: 'burj', guess: 100, player }), {}, now)).status, 503);
  });
});
