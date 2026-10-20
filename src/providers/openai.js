// Any OpenAI-compatible chat completions API (OpenAI, Groq, OpenRouter, Mistral, DeepSeek, xAI, Together,
// Ollama, LM Studio, ...) through the official openai SDK.
import OpenAI from 'openai';

const hostOf = (baseUrl) => {
  try {
    return new URL(baseUrl).host;
  } catch {
    return '';
  }
};

const clients = new Map();
const client = ({ baseUrl, apiKey }) => {
  const id = `${baseUrl}\n${apiKey}`;
  if (!clients.has(id)) {
    clients.set(
      id,
      new OpenAI({
        baseURL: baseUrl,
        apiKey: apiKey || 'not-needed', // local servers don't check it, but the SDK requires one
        dangerouslyAllowBrowser: true,
        maxRetries: 0, // ai.js moves on to a backup model instead of waiting out a retry
        timeout: 30_000,
      }),
    );
  }
  return clients.get(id);
};

// Models that reason before answering. They take reasoning_effort, many reject temperature, and their
// reasoning counts against the token limit, so they get a bigger one.
const REASONING = /(^|[/:])(o\d|gpt-(\d{2}|[5-9])|gpt-oss|deepseek|grok-(4\.[3-9]|[5-9])|gemini-([3-9]|\d{2})|claude|qwq|magistral)|reason|think/i;
const reasons = (model) => REASONING.test(model) && !/non-?(reasoning|thinking)/i.test(model);
// DeepSeek documents low, high and max (and maps medium to high itself): send what it documents.
const effortFor = (host, effort) => (host === 'api.deepseek.com' && effort === 'medium' ? 'high' : effort);
// These APIs want max_completion_tokens; the others (Mistral, DeepSeek, Together, local servers) only max_tokens.
const COMPLETION_TOKENS = new Set(['api.openai.com', 'api.groq.com', 'api.x.ai', 'openrouter.ai']);

const isGroq = (baseUrl) => hostOf(baseUrl) === 'api.groq.com';
const isOpenRouter = (baseUrl) => hostOf(baseUrl) === 'openrouter.ai';
// Web search through chat completions: Groq's browser search for its GPT-OSS models, OpenRouter's search tool.
// Whether a model reads images isn't knowable from its name.
export const capabilities = ({ model, baseUrl }) => ({
  search: (isGroq(baseUrl) && /gpt-oss/i.test(model)) || isOpenRouter(baseUrl),
  vision: undefined,
});
const searchTool = (baseUrl) =>
  isGroq(baseUrl) ? { tools: [{ type: 'browser_search' }], tool_choice: 'required' } : { tools: [{ type: 'openrouter:web_search', parameters: { max_results: 5 } }] };

function params({ model, baseUrl }, task, req, { effort, plain }) {
  const image = task.image?.(req);
  const prompt = task.prompt(req);
  const content = image
    ? [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${image}` } },
      ]
    : prompt;
  const messages = [
    { role: 'system', content: task.system },
    { role: 'user', content },
  ];
  if (plain) return { model, messages };

  const host = hostOf(baseUrl);
  const reasoning = reasons(model);
  // Groq counts the token limit against the per-minute token budget (8K on the free plan), so it gets less room.
  const limit = isGroq(baseUrl) ? (reasoning ? 4096 : 2048) : reasoning ? 16_384 : 8192;
  return {
    model,
    messages,
    ...(COMPLETION_TOKENS.has(host) ? { max_completion_tokens: limit } : { max_tokens: limit }),
    ...(reasoning ? { reasoning_effort: effortFor(host, effort) } : { temperature: 0 }),
    // Groq can leave out the reasoning text, which is never shown anyway.
    ...(reasoning && isGroq(baseUrl) && /gpt-oss/i.test(model) && { include_reasoning: false }),
  };
}

// Text of a streamed delta: a string, or (Mistral's reasoning models) a list of typed pieces.
const deltaText = (content) =>
  Array.isArray(content) ? content.map((part) => (part?.type === 'text' ? (part.text ?? '') : '')).join('') : (content ?? '');

// Some APIs report a failure inside a 200 response or stream instead of with an HTTP status.
function streamError(chunk) {
  const error = chunk?.error ?? (chunk?.x_groq?.error && { message: chunk.x_groq.error });
  if (!error) return null;
  return Object.assign(new Error(typeof error === 'string' ? error : (error.message ?? 'The provider reported an error')), {
    status: Number(error.code) || undefined,
  });
}

// Yields the reply text as it streams. Stopping the iteration early, or options.signal, aborts the request.
export async function* stream(target, task, req, options) {
  const body = params(target, task, req, options);
  const request = { signal: options.signal };
  if (task.search) {
    // The provider searches on its side and returns the reply in one piece when it's done.
    const completion = await client(target).chat.completions.create({ ...body, ...searchTool(target.baseUrl) }, request);
    const error = streamError(completion); // OpenRouter can answer 200 with only an error
    if (error) throw error;
    yield deltaText(completion.choices?.[0]?.message?.content);
    return;
  }
  const response = await client(target).chat.completions.create(
    {
      ...body,
      stream: true,
      // OpenAI pads every chunk against side channels; there is nothing to protect in a quiz answer.
      ...(!options.plain && hostOf(target.baseUrl) === 'api.openai.com' && { stream_options: { include_obfuscation: false } }),
    },
    request,
  );
  for await (const chunk of response) {
    const error = streamError(chunk);
    if (error) throw error;
    // Reasoning models may stream their thoughts in separate fields (reasoning, reasoning_content): skipped.
    const text = deltaText(chunk.choices?.[0]?.delta?.content);
    if (text) yield text;
  }
}

// Opens the connection. A local server also loads the model, which can take many seconds on the first request.
export const warmup = (target) =>
  target.local
    ? client(target).chat.completions.create({ model: target.model, messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1 })
    : client(target).get('/models');

// Speech, image, embedding, moderation and other models that can't answer a quiz in text.
const NOT_CHAT = /whisper|tts|speech|audio|realtime|transcribe|embed|moderation|dall-e|image|sora|guard|rerank|orpheus|davinci|babbage/i;
// Model types Together reports for models that can't chat (`language` and `code` are base models);
// Mistral marks chat ability in its capabilities.
const NOT_CHAT_TYPES = new Set(['language', 'code', 'image', 'embedding', 'moderation', 'rerank', 'audio', 'transcribe', 'video']);

export async function listModels(target) {
  // Most APIs answer {data: [...]}; Together answers with a bare list.
  const body = await client(target).get('/models');
  const models = Array.isArray(body) ? body : (body?.data ?? []);
  return models
    .filter((m) => m?.id && !NOT_CHAT.test(m.id) && !NOT_CHAT_TYPES.has(m.type) && m.capabilities?.completion_chat !== false)
    .map((m) => m.id);
}
