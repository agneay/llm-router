import { GoogleGenAI } from "@google/genai";
import { config } from "../config.js";

let client = null;

export function geminiStatus() {
  return process.env.GEMINI_API_KEY
    ? { available: true, model: config.geminiModel, provider: "gemini" }
    : { available: false, model: config.geminiModel, provider: "gemini", reason: "Set GEMINI_API_KEY in .env to enable Gemini" };
}

function getClient() {
  if (!client) client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

class FirstChunkTimeout extends Error {}

const isTransient = (err) =>
  err instanceof FirstChunkTimeout || /\b(503|429)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand/i.test(err?.message || "");

/**
 * Streams text chunks from Gemini. Messages use the app's {role, content} shape.
 *
 * Gemini often returns 503 "high demand" (or 429), and under load a stream can open and then
 * send nothing. So: retry the main model once, then try each backup model. An attempt that
 * sends no text within GEMINI_FIRST_CHUNK_TIMEOUT_MS counts as failed. Once text has been
 * sent to the user, errors are no longer retried (that would duplicate the answer).
 */
export async function* streamGemini({ system, messages, signal }) {
  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const plan = [config.geminiModel, config.geminiModel, ...config.geminiBackupModels];

  for (let i = 0; i < plan.length; i++) {
    const model = plan[i];
    const attempt = new AbortController();
    const onUserAbort = () => attempt.abort();
    signal?.addEventListener("abort", onUserAbort);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; attempt.abort(); }, config.geminiFirstChunkTimeoutMs);
    let produced = false;
    let finishReason;

    try {
      const stream = await getClient().models.generateContentStream({
        model,
        contents,
        config: { systemInstruction: system, abortSignal: attempt.signal },
      });
      for await (const chunk of stream) {
        if (chunk.text) {
          if (!produced) {
            clearTimeout(timer);
            if (model !== config.geminiModel) yield { model }; // tell the UI which model answered
          }
          produced = true;
          yield chunk.text;
        }
        finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
      }
      if (!produced && timedOut) throw new FirstChunkTimeout(`${model} sent nothing`);
      if (finishReason === "SAFETY") yield "\n\n_Gemini blocked this response for safety reasons._";
      else if (finishReason === "MAX_TOKENS") yield "\n\n_[Response truncated: hit the output limit.]_";
      return;
    } catch (err) {
      const error = timedOut && !produced ? new FirstChunkTimeout(`${model} sent nothing for ${config.geminiFirstChunkTimeoutMs / 1000}s`) : err;
      if (produced || signal?.aborted || !isTransient(error) || i === plan.length - 1) throw error;
      if (i === 0 && !timedOut) await new Promise((r) => setTimeout(r, 1500));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onUserAbort);
    }
  }
}
