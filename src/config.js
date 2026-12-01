import fs from "node:fs";

// Load .env if present (Node 21+ built-in, no dotenv needed)
if (fs.existsSync(".env")) process.loadEnvFile(".env");

const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  ollamaUrl: (env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/$/, ""),
  localModel: env.LOCAL_MODEL || "",
  localThink: env.LOCAL_THINK === "true",
  localMaxContextChars: Number(env.LOCAL_MAX_CONTEXT_CHARS || 24000),
  cloudProvider: (env.CLOUD_PROVIDER || "").toLowerCase(),
  geminiModel: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  geminiBackupModels: (env.GEMINI_BACKUP_MODELS ?? "gemini-3.8-flash")
    .split(",").map((s) => s.trim()).filter(Boolean),
  geminiFirstChunkTimeoutMs: Number(env.GEMINI_FIRST_CHUNK_TIMEOUT_MS || 25000),
  cloudModel: env.CLOUD_MODEL || "claude-opus-5-5",
  cloudEffort: env.CLOUD_EFFORT || "medium",
  cloudFallbacks: (env.CLOUD_FALLBACKS ?? "true") !== "false",
  routerThreshold: Number(env.ROUTER_THRESHOLD || 2.5),
  routerStrategy: env.ROUTER_STRATEGY || "hybrid",
};

export const SYSTEM_PROMPT =
  "You are a helpful, concise assistant inside a chat app. Format answers in Markdown when it helps readability.";
