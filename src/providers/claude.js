import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";

let client = null;

export function claudeStatus() {
  const hasCreds = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  return hasCreds
    ? { available: true, model: config.cloudModel }
    : { available: false, model: config.cloudModel, reason: "Set ANTHROPIC_API_KEY in .env to enable the cloud model" };
}

function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

/** Streams text chunks from Claude. */
export async function* streamClaude({ system, messages, signal }) {
  const params = {
    model: config.cloudModel,
    max_tokens: 64000,
    system,
    messages,
    output_config: { effort: config.cloudEffort },
  };
  if (config.cloudFallbacks) {
    // Server-side refusal fallback: if the model declines, the API retries on a suitable fallback model.
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }

  const stream = getClient().beta.messages.stream(params, { signal });
  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      yield event.delta.text;
    }
  }

  const final = await stream.finalMessage();
  if (final.stop_reason === "refusal") {
    yield "\n\n_The cloud model declined this request._";
  } else if (final.stop_reason === "max_tokens") {
    yield "\n\n_[Response truncated: hit the output limit.]_";
  }
}
