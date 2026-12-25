import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { EPOCH, PER_DAY, dailyDeck, dayNumber, fmt, freshDeck, grade, missBy, missParts, msUntilTomorrow, parse, points, shareText } from '../src/lib/game.js';
import { PAIRS } from '../src/lib/pairs.js';

const ids = PAIRS.map((x) => x.id);

describe('the daily schedule', () => {
  test('day 1 is the epoch date, counted in local days', () => {
    const [y, m, d] = EPOCH;
    assert.equal(dayNumber(new Date(y, m - 1, d, 0, 0, 1)), 1);
    assert.equal(dayNumber(new Date(y, m - 1, d, 23, 59, 59)), 1);
    assert.equal(dayNumber(new Date(y, m - 1, d + 1, 0, 0, 1)), 2);
    assert.equal(dayNumber(new Date(y, m - 1, d + 365)), 366);
  });

  test('the first lap plays the pool in file order, five a day', () => {
    assert.deepEqual(dailyDeck(1, ids), ids.slice(0, 5));
    assert.deepEqual(dailyDeck(2, ids), ids.slice(5, 10));
  });

  test('every day has five different comparisons, every day for years', () => {
    for (let day = 1; day <= 1500; day++) {
      const deck = dailyDeck(day, ids);
      assert.equal(deck.length, PER_DAY);
      assert.equal(new Set(deck).size, PER_DAY);
    }
  });

  test('the same day always gets the same set', () => {
    assert.deepEqual(dailyDeck(400, ids), dailyDeck(400, ids.slice()));
  });

  test('nothing repeats until the whole pool has been played', () => {
    const days = Math.floor(ids.length / PER_DAY);
    const seen = Array.from({ length: days }, (_, k) => dailyDeck(k + 1, ids)).flat();
    assert.equal(new Set(seen).size, seen.length);
  });

  test('the next set opens at local midnight', () => {
    assert.equal(msUntilTomorrow(new Date(2027, 0, 5, 23, 59, 0)), 60_000);
  });
});

describe('fresh sets for retries', () => {
  test('avoids seen ids and always returns a full, distinct set', () => {
    const exclude = ids.slice(0, 10);
    const deck = freshDeck(ids, exclude, PER_DAY, () => 0.42);
    assert.equal(deck.length, PER_DAY);
    assert.equal(new Set(deck).size, PER_DAY);
    for (const id of deck) assert.equal(exclude.includes(id), false);
  });

  test('fills from the rest of the pool when few unseen ids remain', () => {
    const exclude = ids.slice(0, ids.length - 2);
    const deck = freshDeck(ids, exclude, PER_DAY);
    assert.equal(deck.length, PER_DAY);
    assert.equal(new Set(deck).size, PER_DAY);
  });

  test('never deals the same id twice in a set', () => {
    for (let i = 0; i < 50; i++) {
      const deck = freshDeck(ids, [], PER_DAY);
      assert.equal(new Set(deck).size, PER_DAY);
    }
  });
});

describe('reading a guess', () => {
  const cases = [
    ['2.5 million', 2.5e6],
    ['4e9', 4e9],
    ['300k', 3e5],
    ['10^15', 1e15],
    ['1.5 x 10^12', 1.5e12],
    ['1.5 × 10^12', 1.5e12],
    ['a billion', 1e9],
    ['half a million', 5e5],
    ['3,000', 3000],
    ['7.5 quintillion', 7.5e18],
    ['2 bn', 2e9],
    ['about 40', 40],
  ];
  for (const [raw, value] of cases) {
    test(raw, () => {
      const got = parse(raw);
      const tol = 10 ** (-Math.floor(Math.log10(value)) + 6);
      assert.ok(Math.abs(got - value) < tol, `${raw} → ${got}, wanted ${value}`);
    });
  }

  for (const raw of ['', 'banana', '0', '-5', '12 bananas']) {
    test(`refuses ${JSON.stringify(raw)}`, () => {
      assert.equal(parse(raw), null);
    });
  }
});

describe('scoring', () => {
  test('100 when exact, minus 50 per factor of ten, never negative', () => {
    assert.equal(points(500, 500), 100);
    assert.equal(points(5000, 500), 50);
    assert.equal(points(50, 500), 50);
    assert.equal(points(5e6, 500), 0);
    assert.equal(points(null, 500), 0);
  });

  test('the miss reads both ways', () => {
    assert.equal(missBy(1000, 500), '2× high');
    assert.equal(missBy(100, 500), '5× low');
    assert.equal(missBy(510, 500), null);
    assert.deepEqual(missParts(1000, 500), { off: 2, dir: 'high' });
    assert.equal(missParts(510, 500), null);
  });

  test('big numbers read in words', () => {
    assert.equal(fmt(8.8e14), '880 trillion');
    assert.equal(fmt(42000), '42,000');
    assert.equal(fmt(4.6), '4.6');
  });

  test('each band of points has its word', () => {
    assert.deepEqual([100, 90, 89, 60, 59, 30, 29, 0].map((p) => grade(p).word), [
      'Bullseye', 'Bullseye', 'In the ballpark', 'In the ballpark', 'Not bad', 'Not bad', 'Way off', 'Way off',
    ]);
  });

  test('the share text names the day, the score and each round', () => {
    assert.equal(
      shareText(3, [{ p: 95 }, { p: 70 }, { p: 40 }, { p: 0 }, { p: 100 }]),
      'Ballpark #3 305/500\n🟩🟨🟧🟥🟩',
    );
  });
});

test('the pool covers at least one full day', () => {
  assert.ok(PAIRS.length >= PER_DAY);
});
