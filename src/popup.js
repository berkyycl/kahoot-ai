import { DEFAULTS, PRESETS, baseUrlOf, keyFits, keyOwner, loadSettings, missingPart, needsKey, newProfile, presetOf, usable } from './settings.js';

const container = document.getElementById('profiles');
const template = document.getElementById('profile');
const setup = document.getElementById('setup');

const settings = await loadSettings();
const profiles = settings.profiles.map((p) => ({ ...p }));

// ---------- general settings ----------

for (const field of document.querySelectorAll('main [name]')) {
  const key = field.name;
  if (!(key in DEFAULTS) || key === 'profiles') continue;
  if (field.type === 'checkbox') field.checked = settings[key];
  else field.value = settings[key];
  field.addEventListener('input', () => {
    const value =
      field.type === 'checkbox' ? field.checked : field.type === 'number' ? Math.max(0, Number(field.value) || 0) : field.value;
    chrome.storage.local.set({ [key]: value });
  });
}

// ---------- AI profiles ----------

let saveTimer;
let dirty = false; // profile edits not written yet
const flush = () => {
  clearTimeout(saveTimer);
  dirty = false;
  return chrome.storage.local.set({ profiles });
};
const save = () => {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
  showSetup();
};
// Only unsaved edits: a page left open must not overwrite what was changed elsewhere in the meantime.
addEventListener('pagehide', () => dirty && flush());

// The popup and the settings tab can be open at once, and the panel's On/Off button changes `enabled`:
// show changes made elsewhere.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const [key, { newValue }] of Object.entries(changes)) {
    const field = document.querySelector(`main [name="${key}"]`);
    // Skips the field being typed in: its own saves come back here too, and would overwrite the typing.
    if (!(key in DEFAULTS) || key === 'profiles' || !field || newValue === undefined || field === document.activeElement) continue;
    if (field.type === 'checkbox') field.checked = newValue;
    else field.value = newValue;
  }
  const next = changes.profiles?.newValue;
  if (!next || dirty || JSON.stringify(next) === JSON.stringify(profiles)) return;
  profiles.splice(0, profiles.length, ...next.map((p) => ({ ...p })));
  render();
});

function showSetup() {
  const ready = profiles.some(usable);
  setup.textContent = ready ? '✓ Ready' : `⚠ Add ${missingPart(profiles[0]) ?? 'an API key and a model'} below`;
  setup.className = ready ? 'ok' : 'err';
}

const originPattern = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.protocol}//${u.hostname}/*` : null;
  } catch {
    return null;
  }
};

// Model lists per account, so reordering or re-rendering doesn't fetch them again.
const modelLists = new Map();
const accountOf = (p) => [p.preset, baseUrlOf(p), p.apiKey?.trim()].join('|');

function card(profile, index) {
  const node = template.content.firstElementChild.cloneNode(true);
  const $ = (sel) => node.querySelector(sel);
  const field = (name) => node.querySelector(`[name="${name}"]`);

  $('.title').textContent = index === 0 ? 'Main' : `Backup ${index}`;
  for (const [id, preset] of Object.entries(PRESETS)) field('preset').add(new Option(preset.name, id));
  const list = $('datalist');
  list.id = `models-${profile.id}`;
  field('model').setAttribute('list', list.id);

  const fill = () => {
    for (const name of ['preset', 'baseUrl', 'apiKey', 'model', 'fallbacks']) field(name).value = profile[name] ?? '';
  };

  async function checkAccess() {
    const box = $('.access');
    const pattern = originPattern(baseUrlOf(profile));
    box.hidden = !pattern || (await chrome.permissions.contains({ origins: [pattern] }));
    if (!box.hidden) box.querySelector('span').textContent = `Kahoot AI needs your permission to reach ${new URL(baseUrlOf(profile)).host}.`;
  }

  const refresh = () => {
    const preset = presetOf(profile);
    $('.base').hidden = preset.type !== 'openai';
    field('baseUrl').placeholder = preset.baseUrl || 'https://example.com/v1';
    field('apiKey').placeholder = needsKey(profile) ? (preset.keyHint ?? '') : 'Optional for a local server';
    $('.key-link').hidden = !preset.keyUrl;
    $('.key-link').href = preset.keyUrl || '#';
    checkAccess();
  };

  async function loadModels(manual) {
    const note = $('.models-note');
    const missing =
      needsKey(profile) && !profile.apiKey?.trim()
        ? 'Enter the API key first.'
        : presetOf(profile).type === 'openai' && !baseUrlOf(profile)
          ? 'Enter the API base URL first.'
          : null;
    if (missing) return void (note.textContent = manual ? missing : '');
    // Loading on its own, the page only sends a key that may be this provider's; ↻ sends whatever is there.
    if (!manual && !keyFits(profile)) {
      const owner = keyOwner(profile.apiKey);
      note.textContent = owner
        ? `This looks like a ${PRESETS[owner].name} key: pick that provider above.`
        : `This doesn’t look like a ${presetOf(profile).name} key.`;
      return;
    }
    const account = accountOf(profile);
    if (manual || !modelLists.has(account)) {
      note.textContent = 'Loading models…';
      const res = await chrome.runtime.sendMessage({ type: 'models', profile: { ...profile } });
      if (account !== accountOf(profile)) return; // the key or provider changed meanwhile
      if (!res?.ok) return void (note.textContent = manual ? (res?.error ?? 'Couldn’t load the models.') : '');
      modelLists.set(account, res.result);
    }
    if (account !== accountOf(profile)) return;
    const ids = modelLists.get(account);
    list.replaceChildren(...ids.map((id) => new Option(id, id)));
    note.textContent = ids.length ? `${ids.length} models available: start typing to pick one.` : '';
  }

  let modelsTimer;
  node.addEventListener('input', (e) => {
    const name = e.target.name;
    if (!name) return;
    if (name === 'preset') {
      // Another provider: its own address and model suggestions. A key pasted first stays only if it surely is this
      // provider's (Groq's gsk_…); any other key is cleared, so that it never goes to the wrong provider.
      const next = newProfile(e.target.value);
      Object.assign(profile, { preset: next.preset, baseUrl: next.baseUrl, model: next.model, fallbacks: next.fallbacks });
      if (keyOwner(profile.apiKey) !== profile.preset) profile.apiKey = '';
      list.replaceChildren();
      $('.models-note').textContent = '';
      fill();
    } else {
      profile[name] = e.target.value;
    }
    save();
    refresh();
    if (['preset', 'apiKey'].includes(name)) {
      clearTimeout(modelsTimer);
      modelsTimer = setTimeout(() => loadModels(false), 600);
    }
  });

  $('.up').disabled = index === 0;
  $('.down').disabled = index === profiles.length - 1;
  $('.remove').disabled = profiles.length === 1;
  $('.up').onclick = () => move(index, -1);
  $('.down').onclick = () => move(index, 1);
  $('.remove').onclick = () => {
    profiles.splice(index, 1);
    flush();
    render();
    const next = container.children[Math.min(index, profiles.length - 1)];
    (next?.querySelector('.remove:enabled') ?? document.getElementById('add')).focus();
  };
  $('.reveal').onclick = () => {
    const key = field('apiKey');
    key.type = key.type === 'password' ? 'text' : 'password';
    $('.reveal').textContent = key.type === 'password' ? 'Show' : 'Hide';
  };
  $('.grant').onclick = async () => {
    const pattern = originPattern(baseUrlOf(profile));
    if (pattern) await chrome.permissions.request({ origins: [pattern] }).catch(() => false);
    checkAccess();
  };
  $('.load').onclick = () => loadModels(true);
  $('.test').onclick = async () => {
    const result = $('.result');
    if (!usable(profile)) {
      result.className = 'result err';
      result.textContent = `Add ${missingPart(profile)} first.`;
      return;
    }
    await flush();
    result.className = 'result';
    result.textContent = 'Testing…';
    const res = await chrome.runtime.sendMessage({ type: 'test', profile: { ...profile } });
    if (res?.ok) {
      const r = res.result;
      result.className = `result ${r.correct ? 'ok' : 'err'}`;
      result.textContent = r.correct ? `✓ ${r.answer} · ${r.ms} ms` : `✗ It answered ${r.answer}`;
    } else {
      result.className = 'result err';
      result.textContent = res?.error ?? 'No response.';
    }
  };

  fill();
  refresh();
  loadModels(false);
  return node;
}

function move(index, delta) {
  const [profile] = profiles.splice(index, 1);
  profiles.splice(index + delta, 0, profile);
  flush();
  render();
  // Keyboard users keep their place: the same arrow on the moved card, or the other one at the end of the list.
  const card = container.children[index + delta];
  (card.querySelector(`${delta < 0 ? '.up' : '.down'}:enabled`) ?? card.querySelector(delta < 0 ? '.down' : '.up')).focus();
}

function render() {
  container.replaceChildren(...profiles.map(card));
  showSetup();
}

document.getElementById('add').onclick = () => {
  // Suggest a provider that isn't in the list yet.
  const preset = ['groq', 'gemini', 'openrouter', 'openai', 'anthropic'].find((id) => !profiles.some((p) => p.preset === id)) ?? 'custom';
  profiles.push(newProfile(preset));
  flush();
  render();
};

render();
