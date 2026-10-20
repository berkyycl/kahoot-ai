// Google Gemini (and Gemma) through the official @google/genai SDK.
import { GoogleGenAI } from '@google/genai';

const clients = new Map();
const client = (apiKey) => {
  if (!clients.has(apiKey)) clients.set(apiKey, new GoogleGenAI({ apiKey, httpOptions: { timeout: 30_000 } }));
  return clients.get(apiKey);
};

// Thinking levels known to work per model family; other models get the requested level, and a plain
// request if they reject it.
const LEVELS = [
  [/^gemma-/, ['minimal', 'high']],
  [/^gemini-3\.1-flash-lite/, ['minimal', 'high']],
  [/^gemini-3\.8-flash/, ['low', 'medium', 'high']],
];
const thinkingLevel = (model, effort) => {
  const levels = LEVELS.find(([pattern]) => pattern.test(model))?.[1];
  if (!levels || levels.includes(effort)) return effort;
  return effort === 'low' ? levels[0] : levels.at(-1);
};

// Gemma models can't use Google Search and aren't used for screenshots.
export const capabilities = ({ model }) => ({ search: /^gemini-/.test(model), vision: !/^gemma-/.test(model) });

// Yields the reply text as it streams. Stopping the iteration early, or `signal`, aborts the request.
export async function* stream({ apiKey, model }, task, req, { effort, plain, signal }) {
  const image = task.image?.(req);
  const parts = [{ text: task.prompt(req) }];
  if (image) parts.unshift({ inlineData: { mimeType: 'image/jpeg', data: image } });

  const abort = new AbortController();
  try {
    const response = await client(apiKey).models.generateContentStream({
      model,
      contents: [{ role: 'user', parts }],
      config: {
        systemInstruction: task.system,
        maxOutputTokens: 8192, // includes the thinking tokens
        ...(!plain && { thinkingConfig: { thinkingLevel: thinkingLevel(model, effort) } }),
        ...(task.search && { tools: [{ googleSearch: {} }] }),
        abortSignal: signal ? AbortSignal.any([abort.signal, signal]) : abort.signal,
      },
    });
    for await (const chunk of response) {
      const text = chunk.text; // answer text only; thoughts and search metadata are separate
      if (text) yield text;
    }
  } finally {
    abort.abort();
  }
}

export const warmup = ({ apiKey, model }) => client(apiKey).models.get({ model });

// Image, speech, video, embedding and other models that can't answer a quiz in text.
const NOT_CHAT = /tts|image|banana|embedding|live|audio|transcribe|translate|robotics|veo|lyria|imagen|omni|aqa|research|antigravity|computer-use/i;

export async function listModels({ apiKey }) {
  const ids = [];
  for await (const m of await client(apiKey).models.list({ config: { pageSize: 100 } })) {
    const id = (m.name ?? '').replace(/^models\//, '');
    if (id && m.supportedActions?.includes('generateContent') && !NOT_CHAT.test(id)) ids.push(id);
  }
  return ids;
}
