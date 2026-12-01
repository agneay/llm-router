// Picks which cloud provider backs the "Cloud" side of the router.
import { config } from "../config.js";
import { claudeStatus, streamClaude } from "./claude.js";
import { geminiStatus, streamGemini } from "./gemini.js";

export function cloudProvider() {
  if (config.cloudProvider === "gemini" || config.cloudProvider === "claude") return config.cloudProvider;
  // Unset: use whichever key is present, preferring Gemini.
  if (process.env.GEMINI_API_KEY) return "gemini";
  return "claude";
}

export function cloudStatus() {
  return cloudProvider() === "gemini" ? geminiStatus() : { ...claudeStatus(), provider: "claude" };
}

export function streamCloud(args) {
  return cloudProvider() === "gemini" ? streamGemini(args) : streamClaude(args);
}
