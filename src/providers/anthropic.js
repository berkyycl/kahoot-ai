// Anthropic Claude through the official @anthropic-ai/sdk.
import Anthropic from '@anthropic-ai/sdk';

const clients = new Map();
const client = (apiKey) => {
  // Calls come from a chrome-extension:// origin, which the API only accepts with this opt-in. No SDK retries:
  // ai.js moves on to a backup model instead, which is faster than waiting out a retry.
  if (!clients.has(apiKey)) clients.set(apiKey, new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0, timeout: 30_000 }));
  return clients.get(apiKey);
};

// Tuned request settings for models we know. Other Claude models get just the effort setting, and a plain
// request if they reject it.
const KNOWN = {
  'claude-opus-5-5': { fallback: true }, // thinking is always on; effort keeps it short
  'claude-sonnet-5-5': { thinking: { type: 'between_tools' }, fallback: true },
  'claude-haiku-5-5': { thinking: { type: 'disabled' } },
};

// Models that take the dynamic-filtering web search tool.
const SEARCH = /^claude-(opus-(5|4-[6-9])|sonnet-(5|4-6))/;

export const capabilities = ({ model }) => ({ search: SEARCH.test(model), vision: true });

export class RefusalError extends Error {
  refusal = true;
}

// Yields the reply text as it streams. Stopping the iteration early, or `signal`, aborts the request.
export async function* stream({ apiKey, model }, task, req, { effort, plain, signal }) {
  const image = task.image?.(req);
  const content = image
    ? [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
        { type: 'text', text: task.prompt(req) },
      ]
    : task.prompt(req);
  const known = KNOWN[model];

  const response = client(apiKey).beta.messages.stream(
    {
      model,
      max_tokens: 8192,
      system: task.system,
      messages: [{ role: 'user', content }],
      ...(!plain && { output_config: { effort } }),
      ...(!plain && known?.thinking && { thinking: known.thinking }),
      ...(task.search && { tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 3 }] }),
      // Re-run on another model if a safety classifier declines a harmless question (say, about biology).
      ...(!plain && known?.fallback && { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
    },
    { signal },
  );

  for await (const event of response) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
  }
  const message = await response.finalMessage();
  if (message.stop_reason === 'refusal') throw new RefusalError('The model declined to answer this question.');
}

export const warmup = ({ apiKey, model }) => client(apiKey).models.retrieve(model);

export async function listModels({ apiKey }) {
  const ids = [];
  for await (const m of client(apiKey).models.list({ limit: 100 })) ids.push(m.id);
  return ids;
}
