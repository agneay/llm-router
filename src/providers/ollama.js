import { config } from "../config.js";

export async function ollamaStatus() {
  try {
    const res = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { available: false, reason: `Ollama returned ${res.status}`, models: [] };
    const { models = [] } = await res.json();
    const names = models.map((m) => m.name);
    if (!names.length) return { available: false, reason: "Ollama is running but no models are installed (try: ollama pull llama3.2)", models: [] };
    const wanted = config.localModel;
    const model = names.find((n) => n === wanted || n === `${wanted}:latest`) || names[0];
    return { available: true, model, models: names };
  } catch {
    return { available: false, reason: `Ollama not reachable at ${config.ollamaUrl}`, models: [] };
  }
}

// Thinking models (qwen3, deepseek-r1, ...) reason before answering, which is slow for a
// quick local chat. Turn it off for models that support it; others reject the flag.
const thinkingCache = new Map();
async function thinkOptions(model) {
  if (config.localThink) return {};
  if (!thinkingCache.has(model)) {
    try {
      const res = await fetch(`${config.ollamaUrl}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(3000),
      });
      const info = res.ok ? await res.json() : {};
      thinkingCache.set(model, (info.capabilities || []).includes("thinking"));
    } catch {
      return {}; // don't cache failures
    }
  }
  return thinkingCache.get(model) ? { think: false } : {};
}

/** Streams text chunks from Ollama's /api/chat (NDJSON). */
export async function* streamOllama({ model, system, messages, signal }) {
  const res = await fetch(`${config.ollamaUrl}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      stream: true,
      ...(await thinkOptions(model)),
      messages: [{ role: "system", content: system }, ...messages],
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Ollama error ${res.status}: ${await res.text()}`);

  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const obj = JSON.parse(line);
      if (obj.error) throw new Error(obj.error);
      if (obj.message?.content) yield obj.message.content;
      if (obj.done) return;
    }
  }
}

/** Ask the local model to classify a borderline prompt. Returns "SIMPLE" | "COMPLEX" | null. */
export async function judgeWithLocal(model, prompt) {
  try {
    const res = await fetch(`${config.ollamaUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        model,
        stream: false,
        format: "json",
        ...(await thinkOptions(model)),
        options: { temperature: 0 },
        messages: [
          {
            role: "system",
            content:
              'You route chat requests. A small local model can handle SIMPLE requests: casual chat, short facts, simple rewrites, short explanations. ' +
              'COMPLEX requests need a frontier model: multi-step reasoning, non-trivial code, deep analysis, long documents, expert knowledge. ' +
              'Reply with JSON only: {"label":"SIMPLE"} or {"label":"COMPLEX"}.',
          },
          { role: "user", content: prompt.slice(0, 4000) },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const label = JSON.parse(data.message?.content || "{}").label;
    return label === "SIMPLE" || label === "COMPLEX" ? label : null;
  } catch {
    return null;
  }
}
