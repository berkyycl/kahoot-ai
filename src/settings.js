// Shared by the background worker, the content script and the popup.

// Ready-made provider setups. `type` picks the client: Gemini, Anthropic, or any OpenAI-compatible API.
// `model` and `fallbacks` are only suggestions: the user can type any model the provider offers.
export const PRESETS = {
  gemini: {
    name: 'Google Gemini',
    type: 'gemini',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyHint: 'AIza…',
    model: 'gemini-3.8-flash',
    fallbacks: 'gemini-3.5-flash-lite, gemini-3.1-flash-lite',
  },
  anthropic: {
    name: 'Anthropic Claude',
    type: 'anthropic',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    keyHint: 'sk-ant-…',
    model: 'claude-opus-5-5',
    fallbacks: 'claude-haiku-5-5',
  },
  openai: {
    name: 'OpenAI',
    type: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyHint: 'sk-…',
    model: 'gpt-6.1-sol',
    fallbacks: 'gpt-6-luna',
  },
  groq: {
    name: 'Groq',
    type: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    keyHint: 'gsk_…',
    model: 'openai/gpt-oss-120b',
    fallbacks: 'openai/gpt-oss-20b',
  },
  openrouter: {
    name: 'OpenRouter',
    type: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    keyHint: 'sk-or-…',
    model: 'google/gemini-3.8-flash',
    fallbacks: 'openai/gpt-6-luna',
  },
  mistral: {
    name: 'Mistral AI',
    type: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    keyUrl: 'https://console.mistral.ai/api-keys',
    model: 'mistral-large-latest',
    fallbacks: 'mistral-small-latest',
  },
  deepseek: {
    name: 'DeepSeek',
    type: 'openai',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    keyHint: 'sk-…',
    model: 'deepseek-flash',
    fallbacks: 'deepseek-v4-pro',
  },
  xai: {
    name: 'xAI (Grok)',
    type: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai/team/default/api-keys',
    keyHint: 'xai-…',
    model: 'grok-4.7',
    fallbacks: 'grok-4.3',
  },
  together: {
    name: 'Together AI',
    type: 'openai',
    baseUrl: 'https://api.together.ai/v1',
    keyUrl: 'https://api.together.ai/settings/api-keys',
    model: 'openai/gpt-oss-120b',
    fallbacks: 'deepseek-ai/DeepSeek-V4.1-Flash',
  },
  ollama: {
    name: 'Ollama (local)',
    type: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    local: true,
  },
  lmstudio: {
    name: 'LM Studio (local)',
    type: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    local: true,
  },
  custom: {
    name: 'Other OpenAI-compatible API',
    type: 'openai',
    baseUrl: '',
  },
};

export function newProfile(preset = 'gemini') {
  const p = PRESETS[preset] ?? PRESETS.custom;
  return {
    id: Math.random().toString(36).slice(2, 10),
    preset: PRESETS[preset] ? preset : 'custom',
    baseUrl: p.baseUrl ?? '',
    apiKey: '',
    model: p.model ?? '',
    fallbacks: p.fallbacks ?? '',
  };
}

export const DEFAULTS = {
  // Tried top to bottom, each profile's fallback models right after its main model.
  profiles: [newProfile('gemini')],
  mode: 'accuracy', // 'accuracy': search the web and think longer; 'speed': answer at once
  enabled: true, // watch the game and answer
  autoClick: true, // click the answer (otherwise only highlight it)
  prefetch: true, // work on the question while the intro is still on screen
  clickDelayMs: 0,
  captureDelayMs: 800, // screen mode: wait for the shared host screen to catch up
  researchWaitMs: 6000, // accuracy mode: how long to wait for an unfinished web search once the options are up
};

export const presetOf = (profile) => PRESETS[profile?.preset] ?? PRESETS.custom;
export const splitModels = (text) => (text ?? '').split(/[\s,;]+/).filter(Boolean);
export const isLocalUrl = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(url ?? '');
export const needsKey = (profile) => !presetOf(profile).local && !isLocalUrl(baseUrlOf(profile));
// Gemini and Anthropic have fixed endpoints; OpenAI-compatible profiles keep theirs in `baseUrl`.
export const baseUrlOf = (profile) =>
  presetOf(profile).type === 'openai' ? (profile.baseUrl || presetOf(profile).baseUrl || '').trim().replace(/\/+$/, '') : '';
// The start of a provider's keys, where it is known (AIza for Gemini, gsk_ for Groq).
const keyPrefix = (preset) => PRESETS[preset]?.keyHint?.replace('…', '');
// The longest known prefix the key starts with (sk-ant- beats sk-).
const prefixOf = (key) =>
  Object.keys(PRESETS)
    .map(keyPrefix)
    .filter((p) => p && key.startsWith(p))
    .sort((a, b) => b.length - a.length)[0];
// The one provider a key surely belongs to, by its prefix: none for unknown prefixes, or ones several providers
// share (OpenAI and DeepSeek keys both start with sk-).
export function keyOwner(key) {
  const prefix = prefixOf(key?.trim() ?? '');
  const owners = Object.keys(PRESETS).filter((id) => prefix && keyPrefix(id) === prefix);
  return owners.length === 1 ? owners[0] : null;
}
// Whether the key may be this profile's: it starts with the provider's prefix, or, for a provider whose keys have
// no known prefix, it isn't recognizably someone else's.
export function keyFits(profile) {
  const own = keyPrefix(profile.preset);
  const key = profile.apiKey?.trim() ?? '';
  return own ? prefixOf(key) === own : !keyOwner(key);
}
// What a profile still needs before it can answer, or null.
export const missingPart = (profile) =>
  presetOf(profile).type === 'openai' && !baseUrlOf(profile)
    ? 'the API base URL'
    : needsKey(profile) && !profile.apiKey?.trim()
      ? 'an API key'
      : !profile.model?.trim()
        ? 'a model'
        : null;
// A profile can answer once it has a model, and a key unless it talks to a local server.
export const usable = (profile) =>
  !!profile?.model?.trim() &&
  (!needsKey(profile) || !!profile.apiKey?.trim()) &&
  (presetOf(profile).type !== 'openai' || !!baseUrlOf(profile));

// Version 1 kept one key per provider and a single model; that becomes one profile per key.
function migrate(stored) {
  const has = (key) => typeof stored[key] === 'string' && stored[key].trim() !== '';
  if (Array.isArray(stored.profiles) || !(has('geminiApiKey') || has('groqApiKey') || has('apiKey'))) return null;
  const old = typeof stored.model === 'string' ? stored.model : '';
  const keep = (pattern, fallback) => (pattern.test(old) ? old : fallback);
  const profiles = [];
  if (has('geminiApiKey')) {
    profiles.push({
      ...newProfile('gemini'),
      apiKey: stored.geminiApiKey.trim(),
      model: keep(/^(gemini|gemma)-/, 'gemini-3.8-flash'),
      fallbacks: 'gemini-3.5-flash-lite, gemini-3.1-flash-lite, gemma-4-31b-it, gemma-4-26b-a4b-it',
    });
  }
  if (has('groqApiKey')) {
    profiles.push({
      ...newProfile('groq'),
      apiKey: stored.groqApiKey.trim(),
      model: keep(/^(openai\/|qwen\/|meta-|moonshotai\/|minimaxai\/)/, 'openai/gpt-oss-120b'),
    });
  }
  if (has('apiKey')) {
    profiles.push({ ...newProfile('anthropic'), apiKey: stored.apiKey.trim(), model: keep(/^claude-/, 'claude-opus-5-5') });
  }
  // The profile holding the model that was selected goes first.
  const first = profiles.findIndex((p) => p.model === old);
  if (first > 0) profiles.unshift(...profiles.splice(first, 1));
  return profiles;
}

export async function loadSettings() {
  const stored = await chrome.storage.local.get(null);
  const profiles = migrate(stored);
  if (profiles) {
    const mode = stored.priority === 'speed' ? 'speed' : 'accuracy';
    await chrome.storage.local.set({ profiles, mode });
    await chrome.storage.local.remove(['geminiApiKey', 'groqApiKey', 'apiKey', 'model', 'priority']);
    Object.assign(stored, { profiles, mode });
  }
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (stored[key] !== undefined) settings[key] = stored[key];
  return settings;
}
