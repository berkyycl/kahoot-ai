# Kahoot AI

**[Project page](https://berkyycl.github.io/kahoot-ai/)** · A Chrome extension that answers Kahoot questions with the AI model of your choice and clicks the right option the moment it appears.

Bring your own API key: Google Gemini, Anthropic Claude, OpenAI, Groq, OpenRouter, Mistral, DeepSeek, xAI, Together AI, a local model in Ollama or LM Studio, or any other OpenAI-compatible API. Type any model name the provider offers.

<p align="center">
  <img src="docs/panel.png" alt="The on-page panel showing the question, the answer and how long it took" width="560"><br>
  <sub>The on-page panel, shown over a demo page</sub>
</p>

## Features

- **Any provider, any model.** Pick a provider, paste your key, type a model name (or load the list of models your key can use).
- **Two modes.** *Accuracy* looks the question up on the web and lets the model think longer. *Speed* prepares the answer during the question intro and can click within a few dozen milliseconds of the options appearing.
- **Backups.** Add fallback models and backup providers. When one hits a rate limit, runs out of quota or fails, the next one answers the same question.
- **Clicks like a person.** Kahoot ignores clicks made by scripts, so the extension sends real mouse input through Chrome's debugger API.
- **Every common question type.** Quiz, true/false, multi-select and type-answer questions. If the host doesn't show questions on players' devices, the extension can read them from the host's shared screen.
- **Works in any language.** Questions, options and true/false labels in any language.

## Install

You need Chrome or another Chromium browser (Edge, Brave, Opera, Vivaldi), version 120 or newer. Firefox and Safari are not supported: they don't have the `debugger` API the extension clicks with.

**From a release**

1. Download `kahoot-ai.zip` from the [latest release](../../releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the unzipped folder (the one with `manifest.json` in it).

**From source** (needs Node.js 22 or newer)

```bash
git clone https://github.com/berkyycl/kahoot-ai.git
cd kahoot-ai
npm ci
npm run build
```

Then load the `dist` folder with **Load unpacked**.

**Updating**

Unzip the new release over the folder you loaded before, replacing its files, then press the reload button (↻) on the Kahoot AI card in `chrome://extensions`. Keep the same folder: Chrome ties the extension and its settings to it. If you load a new copy from another folder instead, remove the old one first, or both will answer.

## Set up

The settings open in a tab after you install the extension. You can open them again from the toolbar icon (pin it from the puzzle menu first).

1. **Provider:** pick one from the list. For anything not listed, choose *Other OpenAI-compatible API* and enter its base URL.
2. **API key:** paste it. *Get a key* links to the provider's key page.
3. **Model:** type a model name. The ↻ button loads the models your key can use, and they then show up as suggestions while you type.
4. **Test:** answers a sample question and shows how long it took.
5. Optionally add **fallback models** (same key, comma-separated) and **backup providers** (+ Add a backup provider). They are tried top to bottom.

| Provider | Key page | Free option | Good starting point |
| --- | --- | --- | --- |
| Google Gemini | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | Yes, rate-limited | `gemini-3.8-flash`, fallbacks `gemini-3.5-flash-lite, gemini-3.1-flash-lite` |
| Groq | [console.groq.com/keys](https://console.groq.com/keys) | Yes, rate-limited | `openai/gpt-oss-120b`, fallback `openai/gpt-oss-20b` |
| OpenRouter | [openrouter.ai/keys](https://openrouter.ai/keys) | Some free models | `google/gemini-3.8-flash`, fallback `openai/gpt-6-luna`; hundreds more (↻) |
| OpenAI | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | No | `gpt-6.1-sol`, fallback `gpt-6-luna` |
| Anthropic Claude | [console.anthropic.com](https://console.anthropic.com/settings/keys) | No | `claude-opus-5-5`, fallback `claude-haiku-5-5` |
| Mistral AI | [console.mistral.ai](https://console.mistral.ai/api-keys) | | `mistral-large-latest` |
| DeepSeek | [platform.deepseek.com](https://platform.deepseek.com/api_keys) | No | `deepseek-flash`, fallback `deepseek-v4-pro` |
| xAI (Grok) | [console.x.ai](https://console.x.ai/team/default/api-keys) | No | `grok-4.7`, fallback `grok-4.3` |
| Together AI | [api.together.ai](https://api.together.ai/settings/api-keys) | No | `openai/gpt-oss-120b`, fallback `deepseek-ai/DeepSeek-V4.1-Flash` |
| Ollama, LM Studio | runs on your computer | Yes | Any model you have pulled (see [Local models](#local-models)) |

Free tiers have per-model limits that providers change over time. Listing a few fallback models on the same key is the easiest way not to run out in the middle of a game.

<p align="center">
  <img src="docs/settings.png" alt="The settings page with a Gemini main model and a Groq backup" width="380">
</p>

## Use it

Join a game at [kahoot.it](https://kahoot.it) as usual. A small panel appears in the top-left corner (drag it anywhere). It shows the question, the chosen answer, where the answer came from and how long it took:

- `web: “Mars”`: the web search named one of the options word for word, so it was clicked right away.
- `AI + web`: the model chose with the options in view, helped by a web search.
- `early answer “Mars”`: speed mode matched the answer prepared during the question intro.
- `backup gemini-3.5-flash-lite`: the main model was rate limited, and this one answered instead.

When you join a game, Chrome shows a bar saying that Kahoot AI started debugging the browser. That is how the extension clicks; leave the bar open (if you close it, the next click reconnects).

**Panel buttons:** **On/Off** pauses the extension. **Screen** reads questions from the host's shared screen (see below). **–** minimizes the panel.

### When the questions aren't on your screen

Many hosts show the question and options only on the big screen, and players only see colored shapes. If you can see the host's screen in another window or tab (a Zoom, Meet or Teams share, or a stream), click **Screen** in the panel and pick that window. When the options appear, the extension takes a screenshot and the model reads the correct tile's color from it. The shared screen usually lags a little, so the extension waits *Screen delay* (800 ms) first. Your models need to accept images for this.

## How it works

The extension finds the question and options through the `data-functional-selector` attributes in Kahoot's player page.

**Speed mode.** During the question intro (the few seconds before the options appear), the model is asked for a short answer. When the options appear, that answer is matched to them locally, without waiting for the API, and the matching option is clicked. If nothing matches clearly, the question is asked again with the options, labeled A to F (letters, so that options like years or numbers can't be mistaken for their position), and the model replies with a letter.

**Accuracy mode.** During the intro, the model looks the question up on the web where the provider supports it (Google Search on Gemini, browser search on Groq's GPT-OSS models, OpenRouter's search tool, Claude's web search). When the options appear:

1. If the search result names one of the options word for word, that option is clicked immediately.
2. Otherwise the model chooses with the options and the search result in view, with more time to think.
3. If the search is still running, the model is asked without it at once. When the search finishes, a quick answer that is already in and agrees with it is used as is; otherwise the model is asked again with the search result (and a quick answer that arrives later and agrees still wins). If the search takes longer than *Search wait*, the quick answer is used.

Where no model can search (local models, or Gemini's free tier, whose search is switched off after the first refusal), the intro step is the model's own first answer, and the model is asked once more with that answer and the options in view.

Some providers bill web searches on top of the tokens (Anthropic and OpenRouter per search, Gemini beyond its free search quota on paid plans). Speed mode never searches.

**Resilience.** Each model is tried with tuned settings first (reasoning effort, token limits), and with a plain request if it rejects them. Web search that a plan doesn't allow is switched off for a while. A model that is rate limited, out of quota, not found or failing is skipped for a while, and the next fallback or backup answers. So is one that stalls: each model gets a share of the time a question allows, then the next one takes over.

## Settings

| Setting | What it does |
| --- | --- |
| Mode | *Accuracy* (web search, longer thinking: a few seconds, too slow for 5-second questions) or *Speed* (instant, more mistakes) |
| Answer questions automatically | Main switch, same as the panel's On/Off button |
| Click the answer | Off: the right option is only outlined, and you click it yourself |
| Work on the question during its intro screen | The early answer used by both modes |
| Click delay | Waits this long before clicking |
| Search wait | How long to wait for the answer prepared during the intro once the question is up: accuracy mode's web search, and type-answer questions in both modes |
| Screen delay | Screen mode: how long to wait for the shared screen to catch up |

## Supported question types

| Type | |
| --- | --- |
| Quiz (2–6 options), true/false | ✅ |
| Multi-select | ✅ Ticks every correct option and submits |
| Type answer | ✅ Types the answer (at most 20 characters) and submits |
| Questions only on the host's screen | ✅ Single-answer questions, through **Screen** |
| Puzzle, slider | ❌ |
| Poll, word cloud | Answered like a quiz or type-answer question (any answer counts) |

## Local models

Pick *Ollama (local)* or *LM Studio (local)* as the provider and type the name of a model you have downloaded (for example `gpt-oss:20b` or `gemma4` in Ollama, `openai/gpt-oss-20b` in LM Studio). No key is needed. Click **Allow access** on the profile so the extension may talk to the server.

- **Ollama** normally refuses requests from browser extensions. The extension marks its requests to servers on your computer or local network as coming from `localhost`, which Ollama accepts, so no Ollama setting is needed. If the panel still says the server turned the request down, set the environment variable `OLLAMA_ORIGINS=chrome-extension://*` for Ollama and restart it.
- **LM Studio:** start the server in the *Developer* tab. If requests fail, turn on *Enable CORS* in its server settings. If *Require Authentication* is on, paste a token from *Manage Tokens* into the API key field.
- **Another computer:** change the base URL, for example `http://192.168.1.20:11434/v1`. Ollama accepts connections from other computers only when started with `OLLAMA_HOST=0.0.0.0`.

The extension loads the model while you wait in the game lobby, so the first question doesn't wait for it. Small local models get many quiz questions wrong; a bigger model or a cloud provider does much better.

## Troubleshooting

- **“Not set up”:** the panel names what is missing (an API key, a model or the base URL); add it in the settings.
- **“Invalid API key” or “Access denied”:** check the key, and that it belongs to the provider of that profile.
- **“Model not found”:** the provider renamed or retired the model. Click ↻ and pick one from the list. For a custom server, also check the base URL (it usually ends in `/v1`).
- **“Rate limit reached” or “Daily quota used up”:** add fallback models or a backup provider.
- **“No quota on this key”:** the account has no credit or billing set up, or the model isn't in its free tier.
- **“No answer in time”:** the model was too slow or stopped mid-answer. Add a faster fallback, or use speed mode.
- **“Couldn’t click: …”:** the reason follows, for example the option is off screen. Make the window bigger and keep the Kahoot tab in front.
- **No web search (the panel never says “web”):** Gemini's Google Search needs a billing-enabled project; Claude's web search must be enabled by your organization admin in the Anthropic Console; Groq offers it only on its GPT-OSS models. OpenAI, Mistral, DeepSeek, xAI and Together have no web search in their chat API (OpenAI's `gpt-5-search-api` model always searches, if you type it as the model).
- **Wrong answers:** no model knows everything. Use accuracy mode and a stronger model.

## Privacy

Your settings and API keys are stored in your browser (`chrome.storage.local`). Questions go straight from your browser to the provider you set up, and nowhere else. The extension has no server, no analytics and no tracking.

### Permissions

| Permission | Why |
| --- | --- |
| `kahoot.it` | Reads the question and options, and shows the panel |
| The providers' API addresses | Sends questions to the provider you set up |
| `debugger` | Clicks and types in the Kahoot tab (Kahoot ignores clicks made by scripts) |
| `declarativeNetRequestWithHostAccess` | Marks the extension's own requests to local servers as coming from `localhost`, for Ollama |
| `storage` | Keeps your settings |
| Other sites (optional) | Asked for only when you add a custom or local server, for that address alone |

## Development

```bash
npm run watch   # rebuilds dist/ on every change (then press ↻ on the extension card)
npm test        # unit tests, plus the providers against a local mock API
```

| Path | Role |
| --- | --- |
| `src/content.js` | Watches the Kahoot page, decides when and what to ask, clicks, draws the panel, reads the shared screen |
| `src/background.js` | Service worker: routes messages, clicks and types through the DevTools protocol, lets local servers accept the extension's requests |
| `src/ai.js` | Turns the profiles into an ordered list of models, falls back between them, retries with plainer settings, reads answers from the stream |
| `src/tasks.js` | Prompts and answer parsing for each kind of question |
| `src/match.js` | Matches a short answer to the options, in any language |
| `src/providers/` | One file per API type: `gemini.js`, `anthropic.js`, `openai.js` (every OpenAI-compatible API) |
| `src/settings.js` | Provider presets, defaults, profile helpers, migration of old settings |
| `src/popup.html`, `src/popup.js` | The settings page |

If Kahoot changes its page, the selectors to update are in the `SEL` table at the top of `src/content.js`.

## Disclaimer

This project is not affiliated with, endorsed by or connected to Kahoot! ASA. “Kahoot!” is a trademark of Kahoot! ASA.

Use it where it is welcome: your own games, games with friends, or with the host's consent. Using it in quizzes that count for grades or prizes is cheating, and it goes against Kahoot's Terms of Use. You are responsible for how you use it.

## License

[MIT](LICENSE)
