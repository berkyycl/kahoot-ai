// A local stand-in for the Gemini, Anthropic and OpenAI-compatible APIs.
import http from 'node:http';

export async function mockApi(handle) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', async () => {
      const request = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
      requests.push(request);
      try {
        await handle(request, reply(res));
      } catch (err) {
        res.writeHead(500).end(String(err));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const sse = (res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  return (event, data) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
};

function reply(res) {
  return {
    json: (data, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data)),
    empty: (status) => res.writeHead(status).end(),
    error: (status, message, extra = {}) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: status, message, ...extra } })),
    // Raw OpenAI-compatible stream chunks, for odd provider formats.
    chunks: (list) => {
      const send = sse(res);
      for (const chunk of list) send(null, chunk);
      res.end('data: [DONE]\n\n');
    },
    // An OpenAI-compatible stream that starts and then never finishes.
    stall: (text) => {
      sse(res)(null, { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
    },
    // OpenAI-compatible streaming chat completion.
    openai: (text) => {
      const send = sse(res);
      for (const piece of text.match(/[\s\S]{1,4}/g) ?? []) {
        send(null, { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
      }
      res.end('data: [DONE]\n\n');
    },
    // Gemini streamGenerateContent with alt=sse; `thought` text comes first, flagged as thinking.
    gemini: (text, thought) => {
      const send = sse(res);
      if (thought) send(null, { candidates: [{ content: { role: 'model', parts: [{ text: thought, thought: true }] } }] });
      send(null, { candidates: [{ content: { role: 'model', parts: [{ text }] } }] });
      res.end();
    },
    // Anthropic Messages streaming.
    anthropic: (text, stopReason = 'end_turn') => {
      const send = sse(res);
      send('message_start', { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } });
      send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
      send('content_block_stop', { type: 'content_block_stop', index: 0 });
      send('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } });
      send('message_stop', { type: 'message_stop' });
      res.end();
    },
  };
}

// Just enough of chrome.storage.local for settings.js.
export function fakeStorage(initial = {}) {
  const data = structuredClone(initial);
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) => (keys === null ? structuredClone(data) : Object.fromEntries([keys].flat().map((k) => [k, data[k]]))),
        set: async (items) => Object.assign(data, structuredClone(items)),
        remove: async (keys) => [keys].flat().forEach((k) => delete data[k]),
      },
    },
  };
  return data;
}

export const question = { question: 'What is the capital of France?', choices: ['Berlin', 'Madrid', 'Paris', 'Rome'] };
