import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { mockApi, question } from './helpers.js';

// The Gemini and Anthropic SDKs read their base URL from the environment when a client is created.
let api;
let handler = () => {};
before(async () => {
  api = await mockApi((req, res) => handler(req, res));
  process.env.GOOGLE_GEMINI_BASE_URL = api.url;
  process.env.ANTHROPIC_BASE_URL = api.url;
});
after(() => api.close());

const { ask, canSearch, describeError, listModels, targetsOf } = await import('../src/ai.js');
const openaiProvider = await import('../src/providers/openai.js');

let keys = 0;
const fresh = () => `key-${++keys}`; // a new key means a new client and clean per-model state
const compatible = (extra = {}) => ({ id: fresh(), preset: 'custom', baseUrl: `${api.url}/v1`, apiKey: fresh(), model: 'test-model', fallbacks: '', ...extra });
const gemini = (extra = {}) => ({ id: fresh(), preset: 'gemini', apiKey: fresh(), model: 'gemini-3.8-flash', fallbacks: '', ...extra });
const claude = (extra = {}) => ({ id: fresh(), preset: 'anthropic', apiKey: fresh(), model: 'claude-opus-5-5', fallbacks: '', ...extra });
const settings = (profiles, mode = 'speed') => ({ mode, profiles: [profiles].flat() });
const since = (n) => api.requests.slice(n);

describe('OpenAI-compatible APIs', () => {
  test('streams a single-choice answer with tuned settings', async () => {
    handler = (req, res) => res.openai('C');
    const n = api.requests.length;
    const profile = compatible();
    const r = await ask(settings(profile), { kind: 'choice', ...question });
    assert.equal(r.value, 2);
    assert.equal(r.backup, false);
    const [req] = since(n);
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, `Bearer ${profile.apiKey}`);
    assert.equal(req.body.model, 'test-model');
    assert.equal(req.body.stream, true);
    assert.equal(req.body.temperature, 0);
    assert.equal(req.body.max_tokens, 8192);
    assert.equal(req.body.messages[0].role, 'system');
    assert.match(req.body.messages[1].content, /C\) Paris/);
  });

  test('reasoning models get reasoning_effort instead of temperature', async () => {
    handler = (req, res) => res.openai('C');
    const n = api.requests.length;
    await ask(settings(compatible({ model: 'gpt-5-mini' }), 'accuracy'), { kind: 'choice', ...question });
    const [req] = since(n);
    assert.equal(req.body.reasoning_effort, 'high');
    assert.equal(req.body.temperature, undefined);
  });

  test('a model that rejects the tuned settings is retried plain, and stays plain', async () => {
    handler = (req, res) => (req.body.temperature !== undefined ? res.error(400, 'temperature is not supported') : res.openai('C'));
    const profile = compatible();
    let n = api.requests.length;
    assert.equal((await ask(settings(profile), { kind: 'choice', ...question })).value, 2);
    assert.deepEqual(since(n).map((r) => 'temperature' in r.body), [true, false]);
    n = api.requests.length;
    await ask(settings(profile), { kind: 'choice', ...question });
    assert.deepEqual(since(n).map((r) => 'temperature' in r.body), [false]);
  });

  test('reads Mistral-style content pieces and stops on an error inside the stream', async () => {
    const delta = (content) => ({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content } }] });
    handler = (req, res) => res.chunks([delta([{ type: 'thinking', thinking: [{ type: 'text', text: 'A?' }] }]), delta([{ type: 'text', text: 'C' }])]);
    assert.equal((await ask(settings(compatible()), { kind: 'choice', ...question })).value, 2);

    handler = (req, res) => res.chunks([{ error: { code: 502, message: 'Upstream provider failed' }, choices: [{ index: 0, delta: {}, finish_reason: 'error' }] }]);
    const err = await ask(settings(compatible()), { kind: 'choice', ...question }).catch((e) => e);
    assert.match(describeError(err), /^Upstream provider failed \(Other OpenAI-compatible API: test-model\)/);
  });

  test('ignores <think> blocks while reading the answer', async () => {
    handler = (req, res) => res.openai('<think>maybe A, or D?</think>C');
    assert.equal((await ask(settings(compatible()), { kind: 'choice', ...question })).value, 2);
  });

  test('a rate-limited model hands over to its fallback, then rests', async () => {
    handler = (req, res) => (req.body.model === 'main' ? res.error(429, 'Too many requests') : res.openai('C'));
    const profile = compatible({ model: 'main', fallbacks: 'spare, other' });
    let n = api.requests.length;
    const r = await ask(settings(profile), { kind: 'choice', ...question });
    assert.equal(r.value, 2);
    assert.equal(r.backup, true);
    assert.equal(r.model, 'spare');
    assert.deepEqual(since(n).map((x) => x.body.model), ['main', 'spare']);
    n = api.requests.length;
    await ask(settings(profile), { kind: 'choice', ...question });
    assert.deepEqual(since(n).map((x) => x.body.model), ['spare']);
  });

  test('moves on to the next profile and reports the main model’s error when all fail', async () => {
    handler = (req, res) => res.error(404, `The model ${req.body.model} does not exist`);
    const err = await ask(settings([compatible({ model: 'gone' }), compatible({ model: 'also-gone' })]), { kind: 'choice', ...question }).catch((e) => e);
    assert.equal(describeError(err), 'Model not found (Other OpenAI-compatible API: gone): check the model name in the settings. 2 models were tried.');
  });

  test('resting models are still tried, after the others', async () => {
    let limited = new Set(['main']);
    handler = (req, res) => (limited.has(req.body.model) ? res.error(429, 'Too many requests') : res.openai('C'));
    const profile = compatible({ model: 'main', fallbacks: 'spare' });
    assert.equal((await ask(settings(profile), { kind: 'choice', ...question })).model, 'spare');
    limited = new Set(['spare']); // the main model's limit has reset meanwhile; now the spare one is limited
    const n = api.requests.length;
    assert.equal((await ask(settings(profile), { kind: 'choice', ...question })).model, 'main');
    assert.deepEqual(since(n).map((r) => r.body.model), ['spare', 'main']);
  });

  test('a model that can’t take images still answers text questions first', async () => {
    const image = (req) => Array.isArray(req.body.messages[1].content);
    handler = (req, res) =>
      image(req) && req.body.model === 'text-only' ? res.error(404, 'No endpoints found that support image input') : res.openai(image(req) ? 'Blue' : 'C');
    const profile = compatible({ model: 'text-only', fallbacks: 'seeing' });
    assert.equal((await ask(settings(profile), { kind: 'vision', image: 'AAAA' })).model, 'seeing');
    assert.equal((await ask(settings(profile), { kind: 'choice', ...question })).model, 'text-only');
  });

  test('a 403 on one model leaves the account’s other models available', async () => {
    handler = (req, res) => (req.body.model === 'main' ? res.error(403, 'Project does not have access to model main') : res.openai('C'));
    const profile = compatible({ model: 'main', fallbacks: 'spare', preset: 'openai', baseUrl: `${api.url}/v1` });
    assert.equal((await ask(settings(profile), { kind: 'choice', ...question })).model, 'spare');
    const n = api.requests.length;
    assert.equal((await ask(settings(profile), { kind: 'choice', ...question })).model, 'spare');
    assert.deepEqual(since(n).map((r) => r.body.model), ['spare']);
  });

  test('a stream that stalls is cut off, and the next model answers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    handler = (req, res) => (req.body.model === 'slow' ? res.stall('Okay, A is Berlin') : res.openai('C')); // cut off mid-thought
    const n = api.requests.length;
    const answer = ask(settings(compatible({ model: 'slow', fallbacks: 'quick' })), { kind: 'choice', ...question });
    let settled = false;
    answer.catch(() => {}).finally(() => (settled = true));
    while (api.requests.length === n && !settled) await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); // let the stream start
    t.mock.timers.tick(15_000);
    const r = await answer;
    assert.equal(r.model, 'quick');
    assert.equal(r.value, 2);
  });

  test('explains a key without quota, and an address that doesn’t exist', async () => {
    const quota = 'You exceeded your current quota, please check your plan and billing details.';
    handler = (req, res) => res.error(429, quota, { code: 'insufficient_quota' }); // OpenAI: no billing
    let err = await ask(settings(compatible()), { kind: 'choice', ...question }).catch((e) => e);
    assert.match(describeError(err), /^No quota on this key \(Other OpenAI-compatible API: test-model\)/);
    handler = (req, res) => res.error(429, `${quota} Quota exceeded for metric: ...requests, limit: 10. Please retry in 41s.`); // Gemini: per minute
    err = await ask(settings(compatible()), { kind: 'choice', ...question }).catch((e) => e);
    assert.match(describeError(err), /^Rate limit reached/);
    handler = (req, res) => res.error(404, '404 page not found');
    err = await ask(settings(compatible()), { kind: 'choice', ...question }).catch((e) => e);
    assert.match(describeError(err), /^Not found \(.*\): check the model name, and the base URL/);
  });

  test('a model that only closes its <think> tag is read after the reasoning', async () => {
    handler = (req, res) => res.openai('Okay, option A is Berlin, not it. Paris is the capital.</think>C');
    assert.equal((await ask(settings(compatible()), { kind: 'choice', ...question })).value, 2);
  });

  test('a local server that turns the request down gets the Ollama hint', async () => {
    handler = (req, res) => res.empty(403); // Ollama's answer to an origin it doesn't allow
    const err = await ask(settings(compatible({ preset: 'ollama', apiKey: '' })), { kind: 'choice', ...question }).catch((e) => e);
    assert.match(describeError(err), /^The server turned the request down \(Ollama \(local\): test-model\)\. For Ollama, set OLLAMA_ORIGINS/);
  });

  test('warming up a local server loads the model; a cloud API only gets connected to', async () => {
    handler = (req, res) => (req.method === 'GET' ? res.json({ object: 'list', data: [] }) : res.json({ choices: [{ message: { content: 'H' } }] }));
    let n = api.requests.length;
    await openaiProvider.warmup({ baseUrl: `${api.url}/v1`, apiKey: '', model: 'llama3.2', local: true });
    assert.deepEqual(since(n).map((r) => [r.method, r.url, r.body?.model, r.body?.max_tokens]), [['POST', '/v1/chat/completions', 'llama3.2', 1]]);
    n = api.requests.length;
    await openaiProvider.warmup({ baseUrl: `${api.url}/v1`, apiKey: fresh(), model: 'gpt-6-luna', local: false });
    assert.deepEqual(since(n).map((r) => [r.method, r.url]), [['GET', '/v1/models']]);
  });

  test('lists chat models, without speech or embedding ones', async () => {
    handler = (req, res) =>
      res.json({ object: 'list', data: ['b-chat', 'whisper-1', 'a-chat', 'text-embedding-3-small'].map((id) => ({ id, object: 'model' })) });
    assert.deepEqual(await listModels(compatible()), ['a-chat', 'b-chat']);
    // Together answers with a bare list and model types.
    handler = (req, res) => res.json([{ id: 'x/chat-model', type: 'chat' }, { id: 'x/flux', type: 'image' }, { id: 'x/base-8b', type: 'language' }]);
    assert.deepEqual(await listModels(compatible()), ['x/chat-model']);
  });
});

describe('Gemini', () => {
  test('uses Google Search when allowed and reads the FINAL line', async () => {
    handler = (req, res) => res.gemini('Paris is the capital (source 4, 8).\nFINAL: **Paris** 【1】');
    const n = api.requests.length;
    const r = await ask(settings(gemini(), 'accuracy'), { kind: 'research', question: question.question });
    assert.equal(r.value, 'Paris');
    assert.equal(r.searched, true);
    const [req] = since(n);
    assert.match(req.url, /\/models\/gemini-3\.8-flash:streamGenerateContent/);
    assert.deepEqual(req.body.tools, [{ googleSearch: {} }]);
    assert.equal(req.body.generationConfig.thinkingConfig.thinkingLevel, 'low');
  });

  test('carries on without search when grounding is rejected, and remembers it', async () => {
    handler = (req, res) => (req.body.tools ? res.error(429, 'Quota exceeded for grounding requests, limit: 0') : res.gemini('Paris', 'hmm, 4?'));
    const profile = gemini();
    let n = api.requests.length;
    const r = await ask(settings(profile, 'accuracy'), { kind: 'research', question: question.question });
    assert.equal(r.value, 'Paris');
    assert.equal(r.searched, false);
    const calls = since(n);
    assert.deepEqual(calls.map((x) => !!x.body.tools), [true, false]);
    assert.equal(calls[1].body.generationConfig.thinkingConfig.thinkingLevel, 'high');
    n = api.requests.length;
    await ask(settings(profile, 'accuracy'), { kind: 'research', question: question.question });
    assert.deepEqual(since(n).map((x) => !!x.body.tools), [false]);
    assert.equal(canSearch(settings(profile)), false); // so accuracy mode doesn't wait for a search
    assert.equal(canSearch(settings(gemini())), true);
    assert.equal(canSearch(settings(compatible())), false);
  });

  test('maps thinking levels to what Gemma accepts', async () => {
    handler = (req, res) => res.gemini('C');
    let n = api.requests.length;
    await ask(settings(gemini({ model: 'gemma-4-31b-it' })), { kind: 'choice', ...question });
    assert.equal(since(n)[0].body.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
    n = api.requests.length;
    await ask(settings(gemini({ model: 'gemma-4-31b-it' }), 'accuracy'), { kind: 'choice', ...question });
    assert.equal(since(n)[0].body.generationConfig.thinkingConfig.thinkingLevel, 'high');
  });

  test('a used-up daily quota moves to the fallback model', async () => {
    handler = (req, res) =>
      req.url.includes('gemini-3.8-flash') ? res.error(429, 'Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier') : res.gemini('C');
    const r = await ask(settings(gemini({ fallbacks: 'gemini-3.5-flash-lite' })), { kind: 'choice', ...question });
    assert.equal(r.model, 'gemini-3.5-flash-lite');
  });

  test('lists the models that can answer in text', async () => {
    handler = (req, res) =>
      res.json({
        models: [
          { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
          { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
          { name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] },
        ],
      });
    assert.deepEqual(await listModels(gemini()), ['gemini-3.8-flash', 'gemma-4-31b-it']);
  });

  test('screenshots skip Gemma and send the image inline', async () => {
    handler = (req, res) => res.gemini('Blue');
    const n = api.requests.length;
    const r = await ask(settings(gemini({ model: 'gemma-4-31b-it', fallbacks: 'gemini-3.5-flash-lite' })), { kind: 'vision', image: 'AAAA' });
    assert.equal(r.value, 'blue');
    const [req] = since(n);
    assert.match(req.url, /gemini-3\.5-flash-lite/);
    assert.deepEqual(Object.keys(req.body.contents[0].parts[0]), ['inlineData']);
  });
});

describe('Anthropic', () => {
  test('known models get their tuned settings and the refusal fallback', async () => {
    handler = (req, res) => res.anthropic('C');
    const n = api.requests.length;
    await ask(settings(claude(), 'accuracy'), { kind: 'choice', ...question });
    const [req] = since(n);
    assert.match(req.url, /^\/v1\/messages/);
    assert.deepEqual(req.body.output_config, { effort: 'high' });
    assert.equal(req.body.fallbacks, 'default');
    assert.equal(req.body.thinking, undefined);
    assert.match(req.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
  });

  test('Haiku answers without thinking; other models fall back to a plain request if needed', async () => {
    handler = (req, res) => res.anthropic('C');
    let n = api.requests.length;
    await ask(settings(claude({ model: 'claude-haiku-5-5' })), { kind: 'choice', ...question });
    assert.deepEqual(since(n)[0].body.thinking, { type: 'disabled' });

    handler = (req, res) => (req.body.output_config ? res.error(400, 'effort is not supported on this model') : res.anthropic('C'));
    n = api.requests.length;
    await ask(settings(claude({ model: 'claude-older-model' })), { kind: 'choice', ...question });
    assert.deepEqual(since(n).map((x) => !!x.body.output_config), [true, false]);
  });

  test('a refusal is answered by the next model', async () => {
    handler = (req, res) => (req.body.model === 'claude-opus-5-5' ? res.anthropic('', 'refusal') : res.anthropic('C'));
    const r = await ask(settings(claude({ fallbacks: 'claude-sonnet-5-5' })), { kind: 'choice', ...question });
    assert.equal(r.model, 'claude-sonnet-5-5');
  });
});

describe('profiles', () => {
  test('only usable profiles become targets, main model first, duplicates dropped', () => {
    const list = targetsOf(
      settings([
        { id: 'a', preset: 'gemini', apiKey: '', model: 'gemini-3.8-flash' }, // no key
        { id: 'b', preset: 'ollama', apiKey: '', baseUrl: 'http://localhost:11434/v1', model: 'llama3', fallbacks: 'llama3, qwen3' },
        { id: 'c', preset: 'custom', apiKey: 'k', baseUrl: '', model: 'x' }, // no base URL
      ]),
    );
    assert.deepEqual(list.map((t) => t.model), ['llama3', 'qwen3']);
  });

  test('explains what is missing when nothing is set up', async () => {
    await assert.rejects(ask(settings([]), { kind: 'choice', ...question }), /No AI model is set up yet/);
  });
});
