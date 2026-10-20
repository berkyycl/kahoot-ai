import { ask, canSearch, describeError, listModels, test, warmup } from './ai.js';
import { loadSettings } from './settings.js';

// Kahoot ignores synthetic clicks and key presses (it checks event.isTrusted), so input goes through the
// DevTools protocol, which produces real browser input events.
const attachedTabs = new Set();
chrome.debugger.onDetach.addListener(({ tabId }) => attachedTabs.delete(tabId));

// Resolves to true when it attached just now: Chrome then shows its "debugging" bar, which re-lays out the page.
async function attach(tabId) {
  if (attachedTabs.has(tabId)) return false;
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (err) {
    // After a service worker restart our session can still be attached.
    if (!/already attached/i.test(err.message)) throw err;
  }
  attachedTabs.add(tabId);
  return true;
}

// Chrome reports only the detaches it causes itself, so ours are tracked here.
async function detach(tabId) {
  attachedTabs.delete(tabId);
  await chrome.debugger.detach({ tabId }).catch(() => {});
}

// The debugging session (and Chrome's bar about it) ends when the tab leaves Kahoot, or when the extension is
// told not to click. Without the tabs permission, tab.url is only readable on kahoot.it.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (attachedTabs.has(tabId) && !tab.url?.startsWith('https://kahoot.it/')) detach(tabId);
});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.enabled?.newValue === false || changes.autoClick?.newValue === false) attachedTabs.forEach(detach);
});

const cdp = (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params);
// A session that went away unnoticed is attached again on the next command.
const lost = (tabId, err) => {
  if (!/not attached/i.test(err?.message)) throw err;
  attachedTabs.delete(tabId);
};

async function click(tabId, x, y) {
  if (await attach(tabId)) return { relayout: true };
  const button = { x, y, button: 'left', clickCount: 1 };
  try {
    // The session handles commands in order, so the release needn't wait for the press to be acknowledged.
    await Promise.all([
      cdp(tabId, 'Input.dispatchMouseEvent', { ...button, type: 'mousePressed', buttons: 1 }),
      cdp(tabId, 'Input.dispatchMouseEvent', { ...button, type: 'mouseReleased', buttons: 0 }),
    ]);
  } catch (err) {
    lost(tabId, err);
    await attach(tabId);
    return { relayout: true }; // measure again for the debugger bar, then click
  }
  return { relayout: false };
}

async function type(tabId, text) {
  await attach(tabId);
  try {
    await cdp(tabId, 'Input.insertText', { text });
  } catch (err) {
    lost(tabId, err);
    await attach(tabId);
    await cdp(tabId, 'Input.insertText', { text });
  }
}

const handlers = {
  ask: async (msg) => ask(await loadSettings(), msg),
  warmup: async () => warmup(await loadSettings()),
  canSearch: async () => canSearch(await loadSettings()),
  models: (msg) => listModels(msg.profile),
  test: async (msg) => test(await loadSettings(), msg.profile),
  attach: (msg, tabId) => attach(tabId),
  detach: (msg, tabId) => detach(tabId),
  click: (msg, tabId) => click(tabId, msg.x, msg.y),
  type: (msg, tabId) => type(tabId, msg.text),
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender.tab?.id))
    .then((result) => sendResponse({ ok: true, result }))
    .catch((err) => sendResponse({ ok: false, error: describeError(err) }));
  return true; // keep the channel open for the async response
});

// Ollama turns down requests from browser extensions unless OLLAMA_ORIGINS allows them, but it accepts the ones
// from localhost. The extension's own requests to servers on this computer or the local network say they come
// from there, so local models work without that setup. Dynamic rules last until the extension is removed.
const LOCAL_SERVER =
  '^http://(localhost|127(\\.[0-9]+){3}|\\[::1\\]|10(\\.[0-9]+){3}|192\\.168(\\.[0-9]+){2}|172\\.(1[6-9]|2[0-9]|3[01])(\\.[0-9]+){2}|[a-z0-9-]+\\.local)(:[0-9]+)?/';
const trustLocalServers = () =>
  chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'set', value: 'http://localhost' }] },
        condition: { regexFilter: LOCAL_SERVER, initiatorDomains: [chrome.runtime.id] },
      },
    ],
  });

chrome.runtime.onInstalled.addListener(({ reason }) => {
  trustLocalServers();
  // First install: open the settings so the user can add an API key.
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
