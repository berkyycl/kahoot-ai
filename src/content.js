import { exactChoice, matchChoice } from './match.js';
import { DEFAULTS, loadSettings, missingPart, usable } from './settings.js';

// Kahoot marks its UI with data-functional-selector attributes, which survive its class name hashing.
const SEL = {
  joined: '[data-functional-selector^="lobby"], [data-functional-selector="instructions-page"]',
  intro: '[data-functional-selector="question-intro"]',
  introTitle: '[data-functional-selector="question-block-title"]',
  title: '[data-functional-selector="block-title"]',
  answers: '[data-functional-selector^="answer-"]',
  choiceText: '[data-functional-selector^="question-choice-text-"]',
  multiSubmit: '[data-functional-selector="multi-select-submit-button"]',
  textInput: '[data-functional-selector="text-answer-input"]',
  textSubmit: '[data-functional-selector="text-answer-submit"]',
};
const ANSWER_ID = /^answer-\d+$/;
// Kahoot's default tile colors, in option order.
const TILE_COLORS = {
  red: '#e21b3c',
  blue: '#1368ce',
  yellow: '#d89e00',
  green: '#26890c',
  teal: '#0aa3a3',
  purple: '#864cbf',
};

let settings = { ...DEFAULTS };
let joined = false; // the one-time setup for a game is done
let intro = null; // question seen on the intro screen: { title, prefetch, answer, settled, searched }
let introShown = false; // that intro is still on screen
let handled = null; // { key } of the question page being answered: a new object for every new page
let capture = null; // { stream, video } when reading the host's shared screen

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NEVER = new Promise(() => {});
const TIMEOUT = Symbol('timeout');
const textOf = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

async function send(msg) {
  const res = await chrome.runtime.sendMessage(msg);
  if (!res?.ok) throw new Error(res?.error ?? 'The extension did not respond.');
  return res.result;
}
const ask = (req) => send({ type: 'ask', ...req });
const source = (r, fromWeb = false) => `${fromWeb || r.searched ? 'AI + web' : 'AI'}${r.backup ? ` · backup ${r.model}` : ''}`;

// ---------- page watching ----------

function check() {
  if (!settings.enabled) return;
  if (!joined && document.querySelector(SEL.joined)) onJoined();

  const introEl = document.querySelector(SEL.intro);
  if (introEl) return onIntro(textOf(introEl.querySelector(SEL.introTitle)));
  introShown = false;

  const buttons = [...document.querySelectorAll(SEL.answers)]
    .filter((el) => ANSWER_ID.test(el.dataset.functionalSelector) && !el.disabled)
    .map((el) => ({
      el,
      sel: `[data-functional-selector="${el.dataset.functionalSelector}"]`,
      text: textOf(el.querySelector(SEL.choiceText)),
    }));
  if (buttons.length) return onChoices(buttons);

  const input = document.querySelector(SEL.textInput);
  if (input && !input.disabled) return onTypeAnswer();

  handled = null; // off the question page: the next one is new even if its text repeats
}

// In the lobby: get the slow one-time work (the debugger bar, the API connection) done before question one.
function onJoined() {
  joined = true;
  if (settings.autoClick) send({ type: 'attach' }).catch((err) => hud.error(err.message));
  send({ type: 'warmup' }).catch(() => {});
}

function onIntro(title) {
  handled = null;
  if (introShown && intro?.title === title) return;
  introShown = true;
  if (!joined) onJoined();
  else if (settings.autoClick) send({ type: 'attach' }).catch((err) => hud.error(err.message));

  const entry = { title, prefetch: null, answer: null, settled: false, searched: false, canSearch: false };
  intro = entry;
  hud.question(title);
  if (!title) return hud.status('Question coming (its text isn’t shown on this device)');
  if (!settings.prefetch) return hud.status('Question read, waiting for the options…');

  // The intro stays up for a few seconds: answer the question now (in accuracy mode by searching the web, where
  // the model can) and use that once the options appear.
  const accurate = settings.mode === 'accuracy';
  hud.status('Question read, preparing the answer…');
  entry.prefetch = (accurate ? send({ type: 'canSearch' }).catch(() => false) : Promise.resolve(false))
    .then((canSearch) => {
      entry.canSearch = canSearch;
      if (canSearch && intro === entry && introShown) hud.status('Question read, searching the web…');
      return ask({ kind: accurate ? 'research' : 'open', question: title });
    })
    .then((r) => {
      entry.searched = r.searched;
      return r.value;
    })
    .catch(() => null)
    .then((answer) => {
      entry.answer = answer;
      entry.settled = true;
      if (answer && intro === entry && introShown) hud.answer(answer, 'early answer, waiting for the options');
      return answer;
    });
}

async function onChoices(buttons) {
  const title = textOf(document.querySelector(SEL.title)) || intro?.title || '';
  const choices = buttons.map((b) => b.text);
  const key = ['choice', title, ...choices, buttons.length].join('|');
  if (handled?.key === key) return;
  const page = (handled = { key });
  // Still on this question page, and still switched on: late answers for an earlier page are dropped.
  const current = () => handled === page && settings.enabled;

  const multi = !!document.querySelector(SEL.multiSubmit);
  if (!title || !choices.some(Boolean)) {
    if (capture && !multi) return solveFromScreen(current, buttons);
    if (capture) return hud.status('Screen mode can’t answer multi-select questions');
    return hud.status('No question text on this device: use “Screen” to read the host’s shared screen');
  }

  hud.question(title);
  const t0 = performance.now();
  let done = false;
  const finish = (picked, how) => {
    if (done || !current()) return;
    done = true;
    const list = [picked].flat();
    hud.answer(list.map((i) => `${i + 1}) ${choices[i]}`).join(', '), `${how} · ${Math.round(performance.now() - t0)} ms`);
    (multi ? chooseMany(list.map((i) => buttons[i].sel), current) : choose(buttons[list[0]].sel, current)).catch((err) => hud.error(err.message));
  };

  const research = intro?.title === title ? intro : null;
  try {
    if (settings.mode === 'accuracy') await answerCarefully({ title, choices, multi, research, finish, current });
    else await answerFast({ title, choices, multi, research, finish });
  } catch (err) {
    if (!done && current()) hud.error(err.message);
  }
}

// Speed mode: the intro-time answer usually matches an option locally, which makes the click near-instant.
async function answerFast({ title, choices, multi, research, finish }) {
  if (!multi && research?.settled) {
    const index = matchChoice(research.answer, choices);
    if (index !== null) return finish(index, `early answer “${research.answer}”`);
  } else if (!multi && research?.prefetch) {
    research.prefetch.then((answer) => {
      const index = matchChoice(answer, choices);
      if (index !== null) finish(index, `early answer “${answer}”`);
    });
  }
  hud.status('Thinking…');
  const r = await ask({ kind: multi ? 'multi' : 'choice', question: title, choices });
  finish(r.value, source(r));
}

// Accuracy mode: choose with the options in view, helped by what the intro-time web search found.
async function answerCarefully({ title, choices, multi, research, finish, current }) {
  const kind = multi ? 'multi' : 'choice';
  const withNote = (note, fromWeb) => ask({ kind, question: title, choices, note, fromWeb });
  const webPick = (answer) => (!multi && research.searched ? exactChoice(answer, choices) : null);

  // The search finished during the intro.
  if (research?.settled) {
    const index = webPick(research.answer);
    if (index !== null) return finish(index, `web: “${research.answer}”`);
    hud.status('Thinking…');
    const r = await withNote(research.answer, research.searched);
    return finish(r.value, source(r, research.searched && !!research.answer));
  }

  // No search ran (the intro didn't show the question, or prefetch is off): search with the options in view.
  if (!research?.prefetch) {
    hud.status(!multi && (await send({ type: 'canSearch' }).catch(() => false)) ? 'Searching the web…' : 'Thinking…');
    const r = await ask({ kind: multi ? 'multi' : 'choiceSearch', question: title, choices });
    return finish(r.value, source(r));
  }

  // No model can search (local models, Gemini's free tier), so the intro answer is only the model's own first
  // thought: wait for it, then ask once with it. Racing it with another request would only use up rate limits,
  // or queue on a local GPU.
  if (!research.canSearch) {
    hud.status('Thinking…');
    const first = await Promise.race([research.prefetch, sleep(settings.researchWaitMs).then(() => null)]);
    if (!current()) return;
    const index = webPick(first); // a model that could search after all
    if (index !== null) return finish(index, `web: “${first}”`);
    const r = await withNote(first, research.searched);
    return finish(r.value, source(r, research.searched && !!first));
  }

  // The search is still running: ask without it right away, so there is an answer if it runs late.
  hud.status('Thinking while the web search finishes…');
  let quickDone = false;
  const quick = withNote(null)
    .catch(() => null)
    .finally(() => (quickDone = true));
  const arrived = await Promise.race([research.prefetch, sleep(settings.researchWaitMs).then(() => TIMEOUT)]);
  if (!current()) return; // the question ended while the search ran
  if (arrived === TIMEOUT || !arrived) {
    const r = (await quick) ?? (await withNote(null));
    return finish(r.value, source(r));
  }
  const index = webPick(arrived);
  if (index !== null) return finish(index, `web: “${arrived}”`);

  // A quick answer that agrees with the search result is used as is; otherwise ask again with the result.
  const agreeing = multi ? null : matchChoice(arrived, choices);
  const agrees = (r) => r && agreeing !== null && r.value === agreeing;
  if (quickDone && agrees(await quick)) return finish(agreeing, source(await quick, research.searched));
  const hinted = withNote(arrived, research.searched).catch(async (err) => (await quick) ?? Promise.reject(err));
  const confirmed = quick.then((r) => (agrees(r) ? r : NEVER));
  const r = await Promise.race([hinted, confirmed]);
  finish(r.value, source(r, research.searched));
}

async function onTypeAnswer() {
  const title = textOf(document.querySelector(SEL.title)) || intro?.title || '';
  const key = `text|${title}`;
  if (handled?.key === key) return;
  const page = (handled = { key });
  const current = () => handled === page && settings.enabled;
  if (!title) return hud.status('No question text on this device');

  hud.question(title);
  const t0 = performance.now();
  try {
    let answer =
      intro?.title === title && intro.prefetch
        ? await Promise.race([intro.prefetch, sleep(settings.researchWaitMs).then(() => null)])
        : null;
    if (!current()) return;
    if (!answer || answer.length > 20) answer = (await ask({ kind: 'text', question: title })).value;
    if (!current()) return;
    hud.answer(answer, `${Math.round(performance.now() - t0)} ms`);
    if (!settings.autoClick) return hud.status('Suggestion ready');
    if (settings.clickDelayMs) await sleep(settings.clickDelayMs);
    if (!(await clickTarget(SEL.textInput, current)) || stopped(current)) return;
    await send({ type: 'type', text: answer });
    if (await clickTarget(SEL.textSubmit, current)) hud.status('Sent');
  } catch (err) {
    if (current()) hud.error(err.message);
  }
}

// ---------- reading the host's shared screen ----------

async function solveFromScreen(current, buttons) {
  hud.question('(reading the screen)');
  const t0 = performance.now();
  await sleep(settings.captureDelayMs); // the shared stream lags behind this device
  for (let attempt = 0; attempt < 4 && capture && current(); attempt++) {
    try {
      const r = await ask({ kind: 'vision', image: grabFrame() });
      const sel = r.value !== 'none' && tileForColor(buttons, r.value);
      if (sel && current()) {
        hud.answer(r.value, `screen${r.backup ? ` · backup ${r.model}` : ''} · ${Math.round(performance.now() - t0)} ms`);
        return await choose(sel, current);
      }
    } catch (err) {
      if (current()) hud.error(err.message);
      return;
    }
    await sleep(500);
  }
  if (current()) hud.status('No question found on the shared screen');
}

async function startCapture() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    stream.getVideoTracks()[0].addEventListener('ended', stopCapture);
    capture = { stream, video };
    hud.status('Reading questions from the shared screen');
  } catch (err) {
    hud.error(`Couldn’t capture the screen: ${err.message}`);
  }
  hud.sync();
}

function stopCapture() {
  capture?.stream.getTracks().forEach((track) => track.stop());
  capture = null;
  hud.sync();
}

function grabFrame() {
  const { video } = capture;
  const scale = Math.min(1, 1280 / video.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
}

const parseRgb = (css) => {
  const m = css.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
  return m && m[4] !== '0' ? [+m[1], +m[2], +m[3]] : null;
};
const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function tileColor(el) {
  for (const node of [el, ...el.querySelectorAll('*')].slice(0, 20)) {
    const rgb = parseRgb(getComputedStyle(node).backgroundColor);
    if (rgb) return rgb;
  }
  return null;
}

function tileForColor(buttons, color) {
  const target = hexRgb(TILE_COLORS[color]);
  let best = null;
  let bestDist = Infinity;
  for (const { el, sel } of buttons) {
    const rgb = tileColor(document.querySelector(sel) ?? el);
    const dist = rgb ? Math.hypot(...rgb.map((v, i) => v - target[i])) : Infinity;
    if (dist < bestDist) [best, bestDist] = [sel, dist];
  }
  if (bestDist < 120) return best;
  // Custom theme colors: fall back to Kahoot's fixed color order.
  return buttons[Object.keys(TILE_COLORS).indexOf(color)]?.sel ?? null;
}

// ---------- clicking ----------

// Targets are passed as selectors and looked up at click time: Kahoot can re-render a page right after
// showing it, or cover it for a moment during the transition, and the answer often arrives that early.

// `current` says whether the question page is still the one answered; pressing Off or unticking "Click the answer"
// during the click delay or the retries stops the click (or leaves only the outline).
const stopped = (current) => !current() || !settings.autoClick;

async function choose(sel, current) {
  if (!settings.autoClick) return highlight(sel);
  hud.status('Clicking…');
  if (settings.clickDelayMs) await sleep(settings.clickDelayMs);
  if (!(await clickTarget(sel, current))) {
    if (current() && !settings.autoClick) highlight(sel);
    return;
  }
  hud.status('Clicked');
  // A registered answer moves Kahoot to the "answer sent" screen; a still usable button means the click missed.
  await sleep(1200);
  const el = document.querySelector(sel);
  if (el && !el.disabled && clickPoint(el)) hud.error('The click didn’t register: click the option yourself');
}

async function chooseMany(sels, current) {
  if (!settings.autoClick) return sels.forEach(highlight);
  hud.status('Clicking…');
  if (settings.clickDelayMs) await sleep(settings.clickDelayMs);
  for (const sel of sels) if (!(await clickTarget(sel, current))) return;
  if (await clickTarget(SEL.multiSubmit, current)) hud.status('Sent');
}

function highlight(sel) {
  const el = document.querySelector(sel);
  if (!el) return;
  el.style.outline = '6px solid #fff';
  el.style.outlineOffset = '-10px';
  hud.status('Suggestion highlighted');
}

// A visible point inside el, in viewport CSS pixels, that isn't covered by something else.
function clickPoint(el) {
  const r = el.getBoundingClientRect();
  for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.7], [0.7, 0.3], [0.25, 0.25], [0.75, 0.75]]) {
    const x = r.left + r.width * fx;
    const y = r.top + r.height * fy;
    const hit = document.elementFromPoint(x, y);
    if (hit && el.contains(hit)) return { x, y };
  }
  return null;
}

// Why el can't be clicked right now, for the panel.
function blocker(el) {
  if (!el) return 'the option is gone';
  if (el.disabled) return 'the option is disabled';
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return 'the option isn’t visible';
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return 'the option is off screen (make the window bigger)';
  const top = document.elementFromPoint(x, y);
  const name = top?.dataset?.functionalSelector || top?.id || top?.getAttribute('class')?.split(' ')[0] || top?.tagName.toLowerCase();
  return `something covers the option (${name})`;
}

// Retries until the target can really be clicked, or gives up after timeoutMs. False if it didn't click.
async function clickTarget(sel, current, timeoutMs = 2500) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    if (stopped(current)) return false;
    const el = document.querySelector(sel);
    const point = el && !el.disabled ? clickPoint(el) : null;
    if (point) {
      const { relayout } = await send({ type: 'click', ...point });
      if (!relayout) return true;
      // Otherwise the debugger bar just appeared and moved the page: measure again below.
    }
    if (performance.now() > deadline) {
      hud.error(`Couldn’t click: ${blocker(document.querySelector(sel))}`);
      return false;
    }
    await sleep(point ? 300 : 40);
  }
}

// ---------- on-page panel ----------

function createHud() {
  const host = document.createElement('div');
  host.id = 'kahoot-ai-panel';
  host.style.cssText = 'all:initial;position:fixed;top:8px;left:8px;z-index:2147483647';
  const root = host.attachShadow({ mode: 'closed' }); // the page's scripts can't read the panel
  root.innerHTML = `
    <style>
      .box { font: 12px/1.4 system-ui, sans-serif; color: #fff; background: rgba(25, 14, 50, .9);
             border-radius: 8px; padding: 6px 8px; width: 260px; box-shadow: 0 2px 10px rgba(0, 0, 0, .4); }
      .top { display: flex; align-items: center; gap: 4px; cursor: move; user-select: none; touch-action: none; }
      .top b { flex: 1; }
      button { font: inherit; color: inherit; background: rgba(255, 255, 255, .15); border: 0;
               border-radius: 4px; padding: 1px 6px; cursor: pointer; }
      button.on { background: #26890c; }
      .line { margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .line:empty { display: none; }
      #question { opacity: .75; }
      #answer { font-size: 14px; font-weight: 700; }
      #detail { opacity: .6; font-size: 11px; }
      .err { color: #ff9b9b; }
      .min .line { display: none; }
    </style>
    <div class="box">
      <div class="top" title="Drag to move">
        <b>Kahoot AI</b>
        <button id="auto" title="Turn automatic answering on or off"></button>
        <button id="screen" title="If this device doesn't show the question, read the host's shared screen">Screen</button>
        <button id="min" title="Minimize">–</button>
      </div>
      <div class="line" id="status">Ready</div>
      <div class="line" id="question"></div>
      <div class="line" id="answer"></div>
      <div class="line" id="detail"></div>
    </div>`;
  document.body.append(host);

  const $ = (id) => root.getElementById(id);
  const set = (id, text, error = false) => {
    $(id).textContent = text;
    $(id).title = text;
    $(id).classList.toggle('err', error);
  };
  $('auto').onclick = () => chrome.storage.local.set({ enabled: !settings.enabled });
  $('screen').onclick = () => (capture ? stopCapture() : startCapture());
  $('min').onclick = () => root.querySelector('.box').classList.toggle('min');

  // Drag by the title bar; the spot is remembered for next time, in the extension's storage (kahoot.it's own
  // storage would tell the site about the extension, even after it's removed).
  const place = (x, y) => {
    host.style.left = `${Math.max(0, Math.min(x, innerWidth - 60))}px`;
    host.style.top = `${Math.max(0, Math.min(y, innerHeight - 30))}px`;
  };
  chrome.storage.local.get('panelPosition').then(({ panelPosition: saved }) => saved && place(saved.x, saved.y));
  try {
    localStorage.removeItem('kahoot-ai-panel'); // where earlier versions kept it
  } catch {}
  const top = root.querySelector('.top');
  top.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || down.target.closest('button')) return;
    const start = host.getBoundingClientRect();
    // Captured, the drag ends however the pointer is released: button up, a context menu, a touch gesture.
    top.setPointerCapture(down.pointerId);
    const move = (e) => place(start.left + e.clientX - down.clientX, start.top + e.clientY - down.clientY);
    const end = () => {
      top.removeEventListener('pointermove', move);
      top.removeEventListener('lostpointercapture', end);
      chrome.storage.local.set({ panelPosition: { x: parseFloat(host.style.left), y: parseFloat(host.style.top) } });
    };
    top.addEventListener('pointermove', move);
    top.addEventListener('lostpointercapture', end);
  });
  addEventListener('resize', () => place(parseFloat(host.style.left) || 0, parseFloat(host.style.top) || 0));

  return {
    status: (text) => set('status', text),
    error: (text) => set('status', `⚠ ${text}`, true),
    question: (text) => {
      set('question', text);
      set('answer', '');
      set('detail', '');
    },
    answer: (text, detail) => {
      set('answer', `➜ ${text}`);
      set('detail', detail);
    },
    sync: () => {
      $('auto').textContent = settings.enabled ? 'On' : 'Off';
      $('auto').classList.toggle('on', settings.enabled);
      $('screen').classList.toggle('on', !!capture);
    },
  };
}

// ---------- start ----------

const hud = createHud();
const checkSetup = () => {
  if (!settings.profiles.some(usable)) {
    hud.error(`Not set up: click the extension icon and add ${missingPart(settings.profiles[0] ?? {}) ?? 'an API key and a model'}`);
  }
};

const ready = () => settings.enabled && settings.profiles.some(usable);
chrome.storage.onChanged.addListener((changes) => {
  const wasReady = ready();
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key in settings) settings[key] = newValue ?? DEFAULTS[key];
  }
  // The worker detaches the tabs it knows; this one may predate a worker restart.
  if ((changes.enabled && !settings.enabled) || (changes.autoClick && !settings.autoClick)) send({ type: 'detach' }).catch(() => {});
  if (changes.enabled && !settings.enabled) hud.status('Paused');
  else if (changes.profiles || changes.enabled) {
    if (settings.profiles.some(usable)) hud.status('Ready');
    else checkSetup();
  }
  // Just switched on or set up: the question on screen, if there is one, gets answered now.
  if (!wasReady && ready()) handled = null;
  hud.sync();
  check();
});

let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    check();
  });
}).observe(document.body, { childList: true, subtree: true, characterData: true });

loadSettings().then((loaded) => {
  settings = loaded;
  hud.sync();
  checkSetup();
  check();
});
