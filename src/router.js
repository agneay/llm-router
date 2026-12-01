// Decides whether a message should be answered by the local model or the cloud model.
//
// Strategy:
//   1. Hard rule: anything that looks sensitive (secrets, personal/financial data) stays local.
//   2. Score the request for complexity (length, code, reasoning words, freshness, math...).
//   3. Borderline scores can optionally be judged by the local model itself ("hybrid").
//   4. Respect availability: if the chosen side is down, fall back to the other one.

import { config } from "./config.js";
import { judgeWithLocal } from "./providers/ollama.js";

const SENSITIVE = [
  { re: /\b(password|passwd|passcode|pin code|api[_ -]?key|secret key|private key|access token|bearer token)\b/i, label: "credentials" },
  { re: /\b(ssn|social security|passport (no|number)|aadhaa?r|pan card|driver'?s licen[cs]e)\b/i, label: "government ID" },
  { re: /\b(credit card|debit card|cvv|bank account|iban|routing number|account number)\b/i, label: "financial details" },
  { re: /\b(confidential|internal only|under nda|do not share|don'?t share|keep this private|proprietary)\b/i, label: "marked confidential" },
  { re: /\bmy (medical|health|diagnosis|therapy|prescription|salary|home address|phone number)\b/i, label: "personal data" },
  { re: /\b(?:\d[ -]?){13,19}\b/, label: "card-like number" },
  { re: /\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})\b/, label: "API key pattern" },
];

const REASONING = /\b(analy[sz]e|architect(ure)?|design|prove|proof|derive|optimi[sz]e|debug|refactor|compare|trade-?offs?|step[- ]by[- ]step|in (great )?detail|comprehensive|thorough|research|strategy|evaluate|critique|plan out|implement|algorithm|explain why|pros and cons)\b/gi;
const LONG_FORM = /\b(essay|report|article|whitepaper|proposal|business plan|full (code|app|program)|cover letter|story of|\d{3,} words)\b/i;
const FRESHNESS = /\b(latest|today|tonight|yesterday|this (week|month|year)|current(ly)?|recent(ly)?|news|right now|20[2-9]\d)\b/i;
const CODE_HINT = /(```|\b(function|def|class|import|const|let|var|return|SELECT|FROM|WHERE|#include|public static)\b|=>|\{\s*\n)/;
const MATH = /(\\frac|\\int|∫|∑|\bintegral\b|\bderivative\b|\bmatrix\b|\beigen|\bprobability\b|[0-9]\s*[\^*/]\s*[0-9])/i;
const SIMPLE = /^\s*(hi|hello|hey|yo|thanks|thank you|ok(ay)?|cool|good (morning|night|evening)|how are you|what'?s up)\b/i;
const LIGHT_TASK = /\b(fix (the )?(grammar|spelling|typos?)|rephrase|reword|paraphrase|translate|synonym|define|definition of|tl;?dr|one[- ]liner|short answer|in one sentence)\b/i;

function textOf(msg) {
  return typeof msg.content === "string" ? msg.content : "";
}

export function scoreRequest(messages) {
  const last = textOf(messages[messages.length - 1] ?? { content: "" });
  const historyChars = messages.reduce((n, m) => n + textOf(m).length, 0);
  const reasons = [];
  let score = 0;

  // Sensitivity check over the latest message only (earlier turns were already routed).
  const sensitive = SENSITIVE.filter((s) => s.re.test(last)).map((s) => s.label);

  const approxTokens = Math.round(last.length / 4);
  if (approxTokens > 1500) { score += 3; reasons.push(`very long prompt (~${approxTokens} tokens)`); }
  else if (approxTokens > 400) { score += 1.5; reasons.push(`long prompt (~${approxTokens} tokens)`); }

  if (historyChars > config.localMaxContextChars) {
    score += 3; reasons.push("conversation exceeds local context budget");
  }

  if (CODE_HINT.test(last)) { score += 1.5; reasons.push("contains code"); }

  const reasoningHits = [...new Set((last.match(REASONING) || []).map((w) => w.toLowerCase()))];
  if (reasoningHits.length) {
    score += Math.min(3, reasoningHits.length * 1.25);
    reasons.push(`reasoning task (${reasoningHits.slice(0, 3).join(", ")})`);
  }

  if (LONG_FORM.test(last)) { score += 1.5; reasons.push("long-form writing"); }
  if (FRESHNESS.test(last)) { score += 1.5; reasons.push("needs recent knowledge"); }
  if (MATH.test(last)) { score += 1; reasons.push("math"); }

  const questions = (last.match(/\?/g) || []).length;
  if (questions >= 3) { score += 1; reasons.push(`${questions} questions in one message`); }

  if (SIMPLE.test(last) && last.length < 80) { score -= 3; reasons.push("small talk"); }
  if (LIGHT_TASK.test(last)) { score -= 1.5; reasons.push("light text task"); }
  if (last.length < 60 && !reasoningHits.length) { score -= 0.5; reasons.push("short question"); }

  return { score: Math.round(score * 100) / 100, reasons, sensitive };
}

/**
 * @param {Array<{role:string,content:string}>} messages
 * @param {"auto"|"local"|"cloud"} mode
 * @param {{local:{available:boolean,model?:string}, cloud:{available:boolean}}} status
 */
export async function route(messages, mode, status, { allowJudge = true } = {}) {
  const analysis = scoreRequest(messages);
  const { score, reasons, sensitive } = analysis;
  let target;
  let why = [];
  let judged = false;

  if (mode === "local" || mode === "cloud") {
    target = mode;
    why.push(`you chose ${mode === "local" ? "Local" : "Cloud"}`);
  } else if (sensitive.length) {
    target = "local";
    why.push(`kept on device: ${sensitive.join(", ")}`);
  } else {
    target = score >= config.routerThreshold ? "cloud" : "local";

    // Borderline? Let the local model weigh in (cheap, private, fast).
    const borderline = Math.abs(score - config.routerThreshold) <= 1;
    if (borderline && allowJudge && config.routerStrategy === "hybrid" && status.local.available && status.cloud.available) {
      const verdict = await judgeWithLocal(status.local.model, textOf(messages[messages.length - 1]));
      if (verdict) {
        judged = true;
        target = verdict === "COMPLEX" ? "cloud" : "local";
        why.push(`borderline score; local judge said ${verdict.toLowerCase()}`);
      }
    }
    if (!judged) {
      why.push(target === "cloud" ? "complex request" : "simple request");
    }
  }

  // Availability fallback
  let fallback = null;
  if (target === "local" && !status.local.available) {
    if (status.cloud.available && !(sensitive.length && mode === "auto")) {
      fallback = "local model unavailable";
      target = "cloud";
    }
  } else if (target === "cloud" && !status.cloud.available && status.local.available) {
    fallback = "cloud not configured";
    target = "local";
  }
  if (fallback) why.push(`fell back: ${fallback}`);

  return { target, score, threshold: config.routerThreshold, signals: reasons, sensitive, why, judged, fallback };
}
