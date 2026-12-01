# LLM Router

A ChatGPT-style chat app that decides, **message by message**, whether a **local LLM** (via [Ollama](https://ollama.com)) or a **cloud LLM** (Google Gemini or Anthropic Claude) should answer.

- Simple chat, quick rewrites and anything private stay **on your machine**: fast, free and offline.
- Hard questions (design, code, analysis, long writing) go to the **cloud**, where a frontier model does the heavy lifting.
- Every reply shows which model answered and why.

## Features

- **Automatic routing** using a transparent complexity score, plus an optional "local judge" for borderline cases
- **Privacy guard:** messages with passwords, API keys, card numbers, ID numbers or "confidential" text never leave your machine
- **Fallbacks:** if one side is down, overloaded or slow, the other side answers. Gemini can also switch to backup models.
- **Familiar chat UI:** streaming replies, Markdown and code, saved chats, a stop button, and light and dark themes
- **Manual override:** an Auto / Local / Cloud switch
- **Live preview:** a hint above the input predicts the route while you type
- **Pluggable cloud:** Gemini (`@google/genai`) or Claude (`@anthropic-ai/sdk`)

## Quick start

Requirements: [Node.js](https://nodejs.org) 21+ and [Ollama](https://ollama.com). You also need an API key for the cloud side: Gemini (from Google AI Studio) or Claude (from the Anthropic Console).

```bash
git clone https://github.com/agneay/llm-router.git
cd llm-router
npm install

ollama pull qwen3:8b          # any Ollama model works
cp .env.example .env          # Windows: copy .env.example .env
# edit .env and set GEMINI_API_KEY (or ANTHROPIC_API_KEY + CLOUD_PROVIDER=claude)

npm start                     # open http://localhost:3000
```

### One-click launch on Windows

```powershell
powershell -ExecutionPolicy Bypass -File .\create-shortcut.ps1
```

This puts an **LLM Router** shortcut on your desktop. Double-clicking it starts Ollama and the backend if they aren't already running, then opens the chat in your browser. The backend runs in a minimized window; close that window to stop it.

The app also runs with only one side configured. Anything routed to the missing side goes to the one that is available.

## How routing works

The rules are in `src/router.js`.

1. **Privacy first.** Credentials, government IDs, financial details, card-like numbers and text marked "confidential" or as personal data **always stay local**. They are never retried in the cloud.
2. **Complexity score.** Signals add or subtract points:

   | Adds points | Subtracts points |
   |---|---|
   | long prompt or long conversation | small talk ("hi", "thanks") |
   | code | light text tasks (rephrase, translate, define) |
   | reasoning words (design, analyze, debug, compare…) | short questions |
   | long-form writing, recent events, math, many questions | |

3. **Threshold.** A score of `ROUTER_THRESHOLD` (default `2.5`) or higher goes to the cloud. Anything lower stays local.
4. **Hybrid judge.** When the score is within ±1 of the threshold, the local model labels the prompt SIMPLE or COMPLEX (`ROUTER_STRATEGY=hybrid`).
5. **Fallbacks.** If the chosen side fails before answering, the other side takes over.

Click the 🖥 / ☁ badge on any reply to see its score, signals and decision.

## Configuration

All settings live in `.env`. See [`.env.example`](.env.example) for the full list.

| Variable | Default | Purpose |
|---|---|---|
| `LOCAL_MODEL` | first installed | Ollama model, e.g. `qwen3:8b` |
| `LOCAL_THINK` | `false` | Allow "thinking" on reasoning models (slower) |
| `CLOUD_PROVIDER` | auto | `gemini` or `claude` |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Main Gemini model |
| `GEMINI_BACKUP_MODELS` | `gemini-3.8-flash` | Tried when the main model is overloaded |
| `CLOUD_MODEL` | `claude-opus-5-5` | Claude model (when `CLOUD_PROVIDER=claude`) |
| `ROUTER_THRESHOLD` | `2.5` | Lower it to use the cloud more, raise it to stay local more |
| `ROUTER_STRATEGY` | `hybrid` | `heuristic` (rules only) or `hybrid` |

**Choosing a local model:** a model that fits fully in your GPU memory will feel fast. For an 8 GB GPU, 7–8B models such as `qwen3:8b` or `llama3.1:8b` work well.

## API

| Endpoint | Description |
|---|---|
| `GET /api/status` | Whether the local and cloud models are available |
| `POST /api/route` | Preview the routing decision for `{ messages, mode }` without calling a model |
| `POST /api/chat` | Stream a reply as Server-Sent Events: `route`, `delta`, `notice`, `error`, `done` |

## Project structure

```
server.js                 HTTP server, static files, API endpoints
src/config.js             settings loaded from .env
src/router.js             routing decision (privacy, scoring, judge, fallback)
src/providers/ollama.js   local streaming and the borderline judge
src/providers/cloud.js    picks Gemini or Claude
src/providers/gemini.js   Gemini streaming with retries and backup models
src/providers/claude.js   Claude streaming
public/                   chat UI (vanilla JS, no build step)
```

## Security

- API keys are read only from `.env`, which is git-ignored. Never commit it.
- The server listens on `127.0.0.1` only.
- Chat history is stored in your browser's localStorage, not on the server.
