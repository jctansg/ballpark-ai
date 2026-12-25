import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_CFG, buildQuestionMessages, extractJson, languageName, modelReady, modelsEndpoint,
  parseQuestionsReply, questionKey, requestQuestions, resolveEndpoint, validateQuestion,
} from '../src/lib/ai.js';
import { ICONS } from '../src/lib/icons.js';

const goodRaw = {
  q: 'How many times taller is the Eiffel Tower than the Statue of Liberty?',
  a: { name: 'Statue of Liberty', icon: 'Flame', value: '93 m' },
  b: { name: 'Eiffel Tower', icon: 'RadioTower', value: '330 m' },
  r: 3.55,
  show: 'about 3.5',
  how: 'Ground to torch, pedestal included.',
  url: 'https://en.wikipedia.org/wiki/Eiffel_Tower',
};

describe('endpoint helpers', () => {
  test('resolveEndpoint adds the missing path exactly once', () => {
    assert.equal(resolveEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
    assert.equal(resolveEndpoint('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
    assert.equal(resolveEndpoint('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1/chat/completions');
    assert.equal(resolveEndpoint('http://localhost:11434'), 'http://localhost:11434/v1/chat/completions');
    assert.equal(resolveEndpoint(''), '');
  });

  test('modelsEndpoint points at /models', () => {
    assert.equal(modelsEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/models');
  });

  test('modelReady needs a URL and model; key optional off openai.com', () => {
    assert.equal(modelReady(DEFAULT_CFG), false);
    assert.equal(modelReady({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' }), false);
    assert.equal(modelReady({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: 'sk-x' }), true);
    assert.equal(modelReady({ baseUrl: 'http://localhost:11434/v1', model: 'llama3', apiKey: '' }), true);
  });

  test('languageName maps page tags to prompt names', () => {
    assert.equal(languageName('ja'), 'Japanese');
    assert.equal(languageName('vi'), 'Vietnamese');
    assert.equal(languageName('zh-CN'), 'Chinese');
  });
});

describe('parsing and validating model replies', () => {
  test('extractJson tolerates fences and prose and handles braces in strings', () => {
    const raw = 'Here you go:\n```json\n{"questions":[{"q":"A {tricky} one?"}]}\n```\nDone.';
    assert.deepEqual(extractJson(raw), { questions: [{ q: 'A {tricky} one?' }] });
    assert.equal(extractJson('no json here'), null);
  });

  test('parseQuestionsReply accepts an object wrapper or a bare array', () => {
    assert.equal(parseQuestionsReply('{"questions":[{"q":"x"}]}').length, 1);
    assert.equal(parseQuestionsReply('[{"q":"x"}]').length, 1);
    assert.equal(parseQuestionsReply('{broken').length, 0);
  });

  test('accepts a complete question and fills safe defaults', () => {
    const q = validateQuestion(goodRaw, ICONS);
    assert.ok(q);
    assert.match(q.id, /^ai[a-z0-9]+$/);
    assert.equal(q.q, goodRaw.q);
    assert.equal(q.r, 3.55);
    assert.equal(q.source, 'ai');
    // Unknown icon falls back to Sparkles; unsafe URL is dropped.
    const odd = validateQuestion({ ...goodRaw, q: 'How many times longer is a blue whale than a bus?', a: { ...goodRaw.a, icon: 'NotAnIcon' }, url: 'javascript:alert(1)' }, ICONS);
    assert.ok(odd);
    assert.equal(odd.a.icon, 'Sparkles');
    assert.equal(odd.url, '');
    // Missing "?" is appended.
    assert.match(validateQuestion({ ...goodRaw, q: 'How many times wider is the Sun than Earth' }, ICONS).q, /\?$/);
  });

  test('rejects bad ratios, missing sides, short prompts and duplicates', () => {
    assert.equal(validateQuestion({ ...goodRaw, q: 'Short?' }, ICONS), null);
    assert.equal(validateQuestion({ ...goodRaw, r: 1 }, ICONS), null);
    assert.equal(validateQuestion({ ...goodRaw, r: 10_001 }, ICONS), null);
    assert.equal(validateQuestion({ ...goodRaw, r: 'lots' }, ICONS), null);
    assert.equal(validateQuestion({ ...goodRaw, a: { name: '', value: 'x' } }, ICONS), null);
    assert.equal(validateQuestion({ ...goodRaw, b: null }, ICONS), null);
    assert.equal(validateQuestion({ ...goodRaw, a: { name: 'Same', value: '1' }, b: { name: 'same', value: '2' } }, ICONS), null);
    const seen = new Set([questionKey(goodRaw.q)]);
    assert.equal(validateQuestion(goodRaw, ICONS, seen), null);
  });

  test('the prompt asks for the UI language and lists earlier questions', () => {
    const msgs = buildQuestionMessages(5, ['How many times older is the Great Pyramid than the United States?'], 'Japanese', ICONS);
    assert.equal(msgs.length, 2);
    assert.match(msgs[0].content, /Japanese/);
    assert.match(msgs[0].content, /Sparkles/);
    assert.match(msgs[1].content, /Great Pyramid/);
  });
});

describe('requestQuestions', () => {
  const t = (key) => key;

  test('retries invalid replies and returns only valid questions (fresh each call)', async () => {
    const replies = [
      // First reply: one valid, one with a broken ratio, one duplicate-free valid.
      '{"questions":[' +
        JSON.stringify(goodRaw) + ',' +
        JSON.stringify({ ...goodRaw, q: 'How many times heavier is a blue whale than a house cat?', r: 99_999 }) +
        ',{"q":"x"}]}',
    ];
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      const content = replies[0];
      replies.shift();
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      const cfg = { baseUrl: 'https://example.test/v1', apiKey: 'k', model: 'm', temperature: 0.7 };
      const got = await requestQuestions(cfg, { count: 1, exclude: [], langName: 'English', icons: ICONS, t });
      assert.equal(got.length, 1);
      assert.equal(calls, 1);
      assert.equal(got[0].id, validateQuestion(goodRaw, ICONS).id);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('gives up after three attempts when the model never sends a good question', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"questions":[{"q":"no"}]}' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    try {
      const cfg = { baseUrl: 'https://example.test/v1', apiKey: 'k', model: 'm', temperature: 0.7 };
      const got = await requestQuestions(cfg, { count: 5, exclude: [], langName: 'English', icons: ICONS, t });
      assert.deepEqual(got, []);
      assert.equal(calls, 3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('surfaces HTTP errors as friendly messages', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
    try {
      const cfg = { baseUrl: 'https://example.test/v1', apiKey: 'k', model: 'm', temperature: 0.7 };
      await assert.rejects(
        requestQuestions(cfg, { count: 1, exclude: [], langName: 'English', icons: ICONS, t: (k, v) => `${k}:${v?.status ?? ''}` }),
        /err\.requestFailed:401.*bad key/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
