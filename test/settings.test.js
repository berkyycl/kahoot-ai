import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseUrlOf, keyFits, keyOwner, loadSettings, missingPart, newProfile, usable } from '../src/settings.js';
import { fakeStorage } from './helpers.js';

test('version 1 settings become profiles, with the selected model’s provider first', async () => {
  const data = fakeStorage({ geminiApiKey: ' AIza-1 ', groqApiKey: 'gsk_2', model: 'openai/gpt-oss-120b', priority: 'speed', clickDelayMs: 100 });
  const settings = await loadSettings();
  assert.deepEqual(
    settings.profiles.map((p) => [p.preset, p.apiKey, p.model]),
    [
      ['groq', 'gsk_2', 'openai/gpt-oss-120b'],
      ['gemini', 'AIza-1', 'gemini-3.8-flash'],
    ],
  );
  assert.equal(settings.mode, 'speed');
  assert.equal(settings.clickDelayMs, 100);
  assert.equal(data.geminiApiKey, undefined);
  assert.equal(data.priority, undefined);
  assert.ok(Array.isArray(data.profiles));
});

test('a fresh install starts with one empty Gemini profile', async () => {
  fakeStorage({});
  const settings = await loadSettings();
  assert.equal(settings.profiles.length, 1);
  assert.equal(settings.profiles[0].preset, 'gemini');
  assert.equal(usable(settings.profiles[0]), false);
});

test('what makes a profile usable', () => {
  assert.equal(usable({ ...newProfile('gemini'), apiKey: 'k' }), true);
  assert.equal(usable({ ...newProfile('ollama'), model: 'llama3' }), true); // local: no key needed
  assert.equal(usable({ ...newProfile('custom'), apiKey: 'k', model: 'm' }), false); // no base URL
  assert.equal(usable({ ...newProfile('custom'), apiKey: '', model: 'm', baseUrl: 'http://127.0.0.1:8080/v1' }), true);
  assert.equal(usable({ ...newProfile('openai'), apiKey: 'k', model: ' ' }), false);
});

test('base URLs are trimmed and only apply to OpenAI-compatible profiles', () => {
  assert.equal(baseUrlOf({ preset: 'custom', baseUrl: ' https://x.example/v1/ ' }), 'https://x.example/v1');
  assert.equal(baseUrlOf({ preset: 'groq', baseUrl: '' }), 'https://api.groq.com/openai/v1');
  assert.equal(baseUrlOf({ preset: 'gemini', baseUrl: 'https://ignored' }), '');
});

test('tells whose a key is from its prefix', () => {
  assert.equal(keyOwner('gsk_abc'), 'groq');
  assert.equal(keyOwner('AIzaSy-gemini'), 'gemini');
  assert.equal(keyOwner('sk-ant-api03-claude'), 'anthropic'); // the longer prefix wins over OpenAI's sk-
  assert.equal(keyOwner('sk-proj-openai'), null); // OpenAI and DeepSeek keys both start with sk-
  assert.equal(keyOwner('q8x7-no-prefix'), null);
  assert.equal(keyOwner(''), null);
});

test('a key fits a provider unless it is recognizably another provider’s', () => {
  const fits = (preset, apiKey) => keyFits({ ...newProfile(preset), apiKey });
  assert.equal(fits('groq', 'gsk_abc'), true);
  assert.equal(fits('groq', 'AIzaSy-gemini'), false);
  assert.equal(fits('openai', 'sk-ant-api03-claude'), false);
  assert.equal(fits('anthropic', 'sk-ant-api03-claude'), true);
  assert.equal(fits('deepseek', 'sk-proj-openai'), true); // can't be told apart
  assert.equal(fits('mistral', 'q8x7-no-prefix'), true); // Mistral keys have no known prefix
  assert.equal(fits('mistral', 'gsk_groq'), false);
  assert.equal(fits('custom', 'sk-proxy-key'), true);
  assert.equal(fits('ollama', ''), true);
});

test('names the first thing a profile is missing', () => {
  assert.equal(missingPart(newProfile('custom')), 'the API base URL');
  assert.equal(missingPart(newProfile('gemini')), 'an API key');
  assert.equal(missingPart({ ...newProfile('openai'), apiKey: 'sk-x', model: '' }), 'a model');
  assert.equal(missingPart({ ...newProfile('ollama'), model: 'llama3' }), null);
});
