import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { config, SYSTEM_PROMPT } from "./src/config.js";
import { route, scoreRequest } from "./src/router.js";
import { ollamaStatus, streamOllama } from "./src/providers/ollama.js";
import { cloudStatus, streamCloud } from "./src/providers/cloud.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

async function getStatus() {
  const [local, cloud] = await Promise.all([ollamaStatus(), cloudStatus()]);
  return { local, cloud, threshold: config.routerThreshold, strategy: config.routerStrategy };
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

function cleanMessages(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content }));
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Cloud auth failed: check ANTHROPIC_API_KEY.";
  if (err instanceof Anthropic.RateLimitError) return "Cloud rate limit hit; try again shortly.";
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) {
    return "your Anthropic account has no API credits (add some under Plans & Billing in the Console)";
  }
  if (err instanceof Anthropic.APIError) return `Cloud API error (${err.status}): ${err.message}`;
  if (/API key not valid|API_KEY_INVALID/i.test(err?.message)) return "Gemini rejected the API key: check GEMINI_API_KEY.";
  if (/RESOURCE_EXHAUSTED|quota/i.test(err?.message)) return "Gemini quota or rate limit reached; try again shortly.";
  if (/UNAVAILABLE|high demand|\b503\b/i.test(err?.message)) return "Gemini is overloaded right now (503)";
  if (/sent nothing/i.test(err?.message)) return `Gemini didn't respond in time (${err.message})`;
  return err?.message || String(err);
}

async function handleChat(req, res) {
  const body = await readJson(req);
  const messages = cleanMessages(body.messages);
  const mode = ["auto", "local", "cloud"].includes(body.mode) ? body.mode : "auto";
  if (!messages.length || messages[messages.length - 1].role !== "user") {
    return sendJson(res, 400, { error: "messages must end with a user message" });
  }

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  const status = await getStatus();
  if (!status.local.available && !status.cloud.available) {
    send("error", { message: `No model available. Local: ${status.local.reason}. Cloud: ${status.cloud.reason}.` });
    return res.end();
  }

  const decision = await route(messages, mode, status);
  if (decision.target === "local" && !status.local.available) {
    send("error", { message: `This message looks sensitive so it was kept local, but ${status.local.reason}.` });
    return res.end();
  }

  const run = async (target) => {
    const model = target === "local" ? status.local.model : status.cloud.model;
    send("route", { ...decision, target, model });
    const gen = target === "local"
      ? streamOllama({ model, system: SYSTEM_PROMPT, messages, signal: abort.signal })
      : streamCloud({ system: SYSTEM_PROMPT, messages, signal: abort.signal });
    let produced = false;
    for await (const piece of gen) {
      if (typeof piece === "object") {
        // A provider switched to a backup model; update the label in the UI.
        send("route", { ...decision, target, model: piece.model, why: [...decision.why, "main cloud model busy, used backup"] });
        continue;
      }
      produced = true;
      send("delta", { text: piece });
    }
    return produced;
  };

  try {
    await run(decision.target);
    send("done", {});
  } catch (err) {
    if (abort.signal.aborted) return res.end();
    // One retry on the other side, unless that would send sensitive content to the cloud.
    const other = decision.target === "local" ? "cloud" : "local";
    const canRetry = status[other].available && !(other === "cloud" && decision.sensitive.length && mode === "auto");
    if (canRetry) {
      send("notice", { message: `${decision.target} failed (${describeError(err)}); retrying on ${other}.` });
      try {
        await run(other);
        send("done", {});
      } catch (err2) {
        send("error", { message: describeError(err2) });
      }
    } else {
      send("error", { message: describeError(err) });
    }
  }
  res.end();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/api/status") return sendJson(res, 200, await getStatus());
    if (req.method === "POST" && url.pathname === "/api/route") {
      // Preview what the router would do, without calling a model.
      const { messages, mode } = await readJson(req);
      const msgs = cleanMessages(messages);
      return sendJson(res, 200, {
        analysis: scoreRequest(msgs),
        decision: await route(msgs, mode || "auto", await getStatus(), { allowJudge: false }),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/chat") return await handleChat(req, res);

    if (req.method === "GET") {
      const file = path.normalize(path.join(publicDir, url.pathname === "/" ? "index.html" : url.pathname));
      if (file.startsWith(publicDir) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
        return fs.createReadStream(file).pipe(res);
      }
    }
    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: describeError(err) });
    else res.end();
  }
});

server.listen(config.port, "127.0.0.1", async () => {
  const s = await getStatus();
  console.log(`LLM Router running at http://localhost:${config.port}`);
  console.log(`  Local : ${s.local.available ? `ok (${s.local.model})` : s.local.reason}`);
  console.log(`  Cloud : ${s.cloud.available ? `ok (${s.cloud.model})` : s.cloud.reason}`);
});
