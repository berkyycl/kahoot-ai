import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import * as anthropic from './providers/anthropic.js';
import * as gemini from './providers/gemini.js';
import * as openai from './providers/openai.js';
import { baseUrlOf, needsKey, presetOf, splitModels, usable } from './settings.js';
import { TASKS } from './tasks.js';

const CLIENTS = { anthropic, gemini, openai };
const MINUTE = 60_000;
const CHAIN_TIMEOUT_MS = 25_000; // past this the question is over anyway
const ATTEMPT_MS = 15_000; // each model's share of it, when another one could still answer

let lastUse = 0;
const restUntil = new Map(); // model or account → time: rate limited or failing, so the backups go first
const searchOffUntil = new Map(); // model → time: its web search was rejected (plan, quota, org setting)
const plainModels = new Set(); // models that only take plain requests

// Some models put their reasoning into the reply as <think>…</think>, or only close the tag when the prompt
// template opened it. Only the rest is the answer.
const visible = (text) => {
  const shown = text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  const close = shown.lastIndexOf('</think>');
  return close === -1 ? shown : shown.slice(close + '</think>'.length);
};

// Every model to try, in order: each usable profile's main model, then its fallback models.
export function targetsOf(settings) {
  const list = [];
  const seen = new Set();
  for (const profile of settings.profiles ?? []) {
    if (!usable(profile)) continue;
    const preset = presetOf(profile);
    const account = {
      type: preset.type,
      baseUrl: baseUrlOf(profile),
      apiKey: profile.apiKey?.trim() ?? '',
      provider: preset.name,
      local: !needsKey(profile), // a server on this computer or the local network
    };
    const accountKey = [account.type, account.baseUrl, account.apiKey].join('|');
    for (const model of [profile.model.trim(), ...splitModels(profile.fallbacks)]) {
      const key = `${accountKey}|${model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ ...account, model, key, accountKey, caps: CLIENTS[account.type].capabilities({ model, baseUrl: account.baseUrl }) });
    }
  }
  return list;
}

const status = (err) => (typeof err?.status === 'number' ? err.status : undefined);
const offline = (err) =>
  err instanceof Anthropic.APIConnectionError ||
  err instanceof OpenAI.APIConnectionError ||
  (!status(err) && err instanceof TypeError && /fetch|network|load failed/i.test(err.message));
const keyProblem = (err) => status(err) === 401 || (status(err) === 400 && /api[ _-]?key/i.test(err.message));
const daily = (err) => /per ?day|daily|RPD/i.test(err?.message ?? '');
// The key has no quota at all: no billing set up (OpenAI's insufficient_quota), or a model outside the free tier
// (Gemini's "limit: 0"). Gemini words its ordinary rate limits like OpenAI's no-quota error, so the code decides.
const noQuota = (err) => err?.code === 'insufficient_quota' || /insufficient_quota|\blimit: 0\b/i.test(err?.message ?? '');
// OpenRouter has no provider for this model that takes the request's tools or images.
const unsupported = (err) => status(err) === 404 && /no endpoints found that support/i.test(err?.message ?? '');

// The request itself was turned down: worth retrying on the same model with simpler settings.
// 413: the token limit didn't fit the per-minute budget. When searching, 402 and 404: OpenRouter bills web searches
// even on free models, and some models take no tools there.
function rejected(err, searching) {
  if (/api[ _-]?key/i.test(err?.message ?? '')) return false;
  const s = status(err);
  if (searching) return [400, 402, 403, 404, 413, 422].includes(s) || (s === 429 && /ground|search|tool|browser/i.test(err.message));
  return [400, 413, 422].includes(s);
}

// How long to leave a failing model (or its whole account) alone before trying it first again.
function rest(target, err) {
  const s = status(err);
  const until = (ms) => Date.now() + ms;
  if (s === 429) restUntil.set(target.key, until(noQuota(err) ? 60 * MINUTE : daily(err) ? 15 * MINUTE : MINUTE));
  else if (keyProblem(err)) restUntil.set(target.accountKey, until(10 * MINUTE));
  // A 403 is about this model (no access to it), not the whole key.
  else if (s === 403) restUntil.set(target.key, until(target.local ? 20_000 : 10 * MINUTE));
  else if (s === 404 && !unsupported(err)) restUntil.set(target.key, until(30 * MINUTE));
  else if (s >= 500 || offline(err) || err?.timeout) restUntil.set(target.key, until(20_000));
}
const restOf = (target) => Math.max(restUntil.get(target.key) ?? 0, restUntil.get(target.accountKey) ?? 0);
// Models in the order they are asked: the ready ones, then the resting ones, the soonest back first (their limit may
// have reset already).
function inLine(targets, now) {
  const ready = targets.filter((t) => restOf(t) <= now);
  const waiting = targets.filter((t) => restOf(t) > now).sort((a, b) => restOf(a) - restOf(b));
  return { ready, order: [...ready, ...waiting] };
}

export async function ask(settings, req) {
  const task = TASKS[req.kind];
  if (!task) throw new Error(`Unknown question type: ${req.kind}`);
  let targets = targetsOf(settings);
  if (!targets.length) throw new Error('No AI model is set up yet: click the extension icon, add an API key and a model.');
  if (task.image) targets = targets.filter((t) => t.caps.vision !== false);
  if (!targets.length) throw new Error('None of your models can read screenshots: add a model that accepts images.');

  const now = Date.now();
  const { ready, order } = inLine(targets, now);
  // The last ready model (the resting ones after it will likely fail too) gets what time is left, and one retry
  // after a hiccup. The others get a share, so that a model that hangs leaves time for the next one.
  const lastChance = (ready.length || order.length) - 1;

  const deadline = now + CHAIN_TIMEOUT_MS;
  let firstError;
  let tried = 0;
  for (const [i, target] of order.entries()) {
    if (tried && Date.now() > deadline) break;
    tried++;
    const budget = { deadline, capped: i !== lastChance };
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await askWith(settings, req, task, target, budget);
        return { ...result, model: target.model, provider: target.provider, backup: target.key !== targets[0].key };
      } catch (err) {
        const hiccup = status(err) >= 500 || offline(err);
        if (hiccup && attempt === 0 && i === lastChance && Date.now() < deadline) continue;
        // A slow web search says nothing about how fast the model answers without one.
        if (!(err?.timeout && task.search)) rest(target, err);
        firstError ??= Object.assign(err instanceof Error ? err : new Error(String(err)), { target });
        break;
      }
    }
  }
  firstError.tried = tried;
  throw firstError;
}

// One model: web search if the task wants it and the model has it, then without search, then a plain request.
async function askWith(settings, req, task, target, budget) {
  const plainOnly = plainModels.has(target.key);
  const variants = [];
  if (task.search && target.caps.search && !(searchOffUntil.get(target.key) > Date.now())) variants.push({ task, plain: plainOnly });
  const base = task.search ? TASKS[task.withoutSearch] : task;
  if (!plainOnly) variants.push({ task: base, plain: false });
  variants.push({ task: base, plain: true });

  let lastError;
  let tunedRejected = false;
  let searchRejected = false;
  for (const variant of variants) {
    try {
      const result = await run(settings, req, variant.task, target, variant.plain, budget);
      if (variant.plain && tunedRejected) {
        // The plain request worked where the tuned one didn't: the settings were the problem, maybe for the
        // search too. From now on the model gets plain requests, and the search gets another chance.
        plainModels.add(target.key);
        if (searchRejected) searchOffUntil.delete(target.key);
      }
      return result;
    } catch (err) {
      if (!rejected(err, !!variant.task.search)) throw err;
      if (variant.task.search) {
        searchOffUntil.set(target.key, Date.now() + 10 * MINUTE);
        searchRejected = true;
      } else if (!variant.plain) {
        tunedRejected = true;
      }
      lastError = err;
    }
  }
  throw lastError;
}

async function run(settings, req, task, target, plain, budget) {
  // Accuracy mode lets the model think longer, except while searching (that mostly means longer browsing).
  const effort = settings.mode === 'accuracy' && !task.search ? 'high' : task.effort;
  const t0 = performance.now();
  const elapsed = () => Math.round(performance.now() - t0);
  lastUse = Date.now();

  // The SDKs stop timing a request once its response starts, so a stream that stalls halfway is cut off here.
  const timer = new AbortController();
  const until = budget.capped ? Math.min(Date.now() + ATTEMPT_MS, budget.deadline) : budget.deadline;
  const timeout = setTimeout(() => timer.abort(), Math.max(1000, until - Date.now()));
  const late = () => Object.assign(new Error('No answer in time'), { timeout: true });
  let text = '';
  try {
    for await (const delta of CLIENTS[target.type].stream(target, task, req, { effort, plain, signal: timer.signal })) {
      text += delta;
    }
  } catch (err) {
    throw timer.signal.aborted ? late() : err;
  } finally {
    clearTimeout(timeout);
  }
  // The openai SDK ends an aborted stream quietly: what arrived is only part of the reply.
  if (timer.signal.aborted) throw late();
  const value = task.parse(visible(text), req);
  if (value === null) throw new Error(`Couldn't read an answer in the reply: "${visible(text).trim().slice(-60)}"`);
  return { value, ms: elapsed(), searched: !!task.search };
}

// Whether a research question would search the web now: the first model in line can, and its search isn't off.
export function canSearch(settings) {
  const now = Date.now();
  const [first] = inLine(targetsOf(settings), now).order;
  return !!first?.caps.search && !(searchOffUntil.get(first.key) > now);
}

// Opens the connection to the first model's API ahead of the question, so the real request skips the handshake.
export async function warmup(settings) {
  const [first] = targetsOf(settings);
  if (!first || Date.now() - lastUse < 20_000) return;
  lastUse = Date.now();
  await CLIENTS[first.type].warmup(first).catch(() => {});
}

// Model names the profile's API offers, for the model field's suggestions.
export async function listModels(profile) {
  const preset = presetOf(profile);
  const ids = await CLIENTS[preset.type].listModels({ apiKey: profile.apiKey?.trim() ?? '', baseUrl: baseUrlOf(profile) });
  return [...new Set(ids)].sort();
}

// Answers a sample question with one profile's main model only.
export async function test(settings, profile) {
  const choices = ['Berlin', 'Madrid', 'Paris', 'Rome'];
  const single = { ...settings, mode: 'speed', profiles: [{ ...profile, fallbacks: '' }] };
  const result = await ask(single, { kind: 'choice', question: 'What is the capital of France?', choices });
  return { ...result, answer: choices[result.value], correct: result.value === 2 };
}

const short = (text) => String(text ?? '').replace(/\s+/g, ' ').slice(0, 160);

export function describeError(err) {
  const s = status(err);
  const target = err?.target;
  const where = target ? ` (${target.provider}: ${target.model})` : '';
  const more = err?.tried > 1 ? ` ${err.tried} models were tried.` : '';
  if (err?.refusal) return `The model declined to answer${where}.${more}`;
  if (err?.timeout) return `No answer in time${where}.${more}`;
  if (keyProblem(err)) return `Invalid API key${where}.${more}`;
  if (s === 403 && target?.local) return `The server turned the request down${where}. For Ollama, set OLLAMA_ORIGINS="chrome-extension://*" and restart it.${more}`;
  if (s === 403) return `Access denied${where}: the key may not have access to this model.${more}`;
  if (unsupported(err)) return `The model can’t take this request${where}: ${short(err.message)}${more}`;
  // A wrong base URL also gives a 404, without naming the model (and a model list names none).
  if (s === 404 && !target) return 'Not found: check the API base URL (it usually ends in /v1).';
  if (s === 404 && target.type === 'openai' && !String(err.message).includes(target.model)) {
    return `Not found${where}: check the model name, and the base URL (it usually ends in /v1).${more}`;
  }
  if (s === 404) return `Model not found${where}: check the model name in the settings.${more}`;
  if (s === 429 && noQuota(err)) return `No quota on this key${where}: check its plan and billing, or add a backup provider.${more}`;
  if (s === 429) return `${daily(err) ? 'Daily quota used up' : 'Rate limit reached'}${where}. Add a backup model in the settings.${more}`;
  if (offline(err)) return `Can't reach the API${where}: check your connection or the base URL.${more}`;
  if (s) return `API error ${s}${where}: ${short(err.message)}${more}`;
  return `${short(err?.message ?? err)}${where}${more}`;
}
