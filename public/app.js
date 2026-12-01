// ---------- State ----------
const STORE_KEY = "llm-router-chats";
let chats = load();
let currentId = null;
let mode = "auto";
let controller = null;

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch { return []; }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(chats)); } catch {}
}
const current = () => chats.find((c) => c.id === currentId);

// ---------- Elements ----------
const $ = (id) => document.getElementById(id);
const messagesEl = $("messages");
const input = $("input");
const sendBtn = $("sendBtn");
const preview = $("routePreview");

// ---------- Rendering ----------
function md(text) {
  if (window.marked && window.DOMPurify) return DOMPurify.sanitize(marked.parse(text));
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML.replace(/\n/g, "<br>");
}

function renderList() {
  const list = $("chatList");
  list.innerHTML = "";
  for (const chat of [...chats].reverse()) {
    const item = document.createElement("button");
    item.className = "chat-item" + (chat.id === currentId ? " active" : "");
    item.innerHTML = `<span></span><b class="del" title="Delete">×</b>`;
    item.querySelector("span").textContent = chat.title;
    item.onclick = (e) => {
      if (e.target.classList.contains("del")) {
        chats = chats.filter((c) => c.id !== chat.id);
        if (currentId === chat.id) currentId = null;
        save(); renderList(); renderChat();
      } else {
        currentId = chat.id; renderList(); renderChat();
      }
    };
    list.appendChild(item);
  }
}

function routeLabel(route) {
  const icon = route.target === "local" ? "🖥" : "☁";
  const side = route.target === "local" ? "Local" : "Cloud";
  return `${icon} ${side} · ${route.model}`;
}

function routeDetails(route) {
  const parts = [`<b>Decision:</b> ${route.why.join("; ")}`];
  parts.push(`<b>Complexity score:</b> ${route.score} (cloud at ≥ ${route.threshold})`);
  if (route.signals?.length) parts.push(`<b>Signals:</b> ${route.signals.join(", ")}`);
  if (route.sensitive?.length) parts.push(`<b>Sensitive:</b> ${route.sensitive.join(", ")}`);
  return parts.join("<br>");
}

function addMessageEl(msg) {
  $("empty")?.remove();
  const wrap = document.createElement("div");
  wrap.className = `msg ${msg.role}`;
  if (msg.role === "assistant") {
    if (msg.route) {
      const badge = document.createElement("button");
      badge.className = `badge ${msg.route.target}`;
      badge.textContent = routeLabel(msg.route);
      badge.title = "Why this model?";
      const why = document.createElement("div");
      why.className = "why";
      why.innerHTML = routeDetails(msg.route);
      badge.onclick = () => why.classList.toggle("open");
      wrap.append(badge, why);
    }
    for (const n of msg.notices || []) {
      const el = document.createElement("div");
      el.className = "notice"; el.textContent = n; wrap.appendChild(el);
    }
  }
  const bubble = document.createElement("div");
  bubble.className = "bubble" + (msg.error ? " error" : "");
  if (msg.role === "user") bubble.textContent = msg.content;
  else bubble.innerHTML = md(msg.content || msg.error || "");
  wrap.appendChild(bubble);
  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return { wrap, bubble };
}

function renderChat() {
  messagesEl.innerHTML = "";
  const chat = current();
  if (!chat || !chat.messages.length) {
    messagesEl.innerHTML = `
      <div class="empty" id="empty">
        <h1>What can I help with?</h1>
        <p>Each message is routed automatically: simple or private prompts run on your <b>local</b> model, complex ones go to the <b>cloud</b>.</p>
        <div class="suggestions">
          <button>Hi! How are you today?</button>
          <button>Design a rate limiter for a multi-region API and compare the trade-offs</button>
          <button>Rephrase this: "we gonna ship it tmrw"</button>
          <button>My password is hunter2 — is it strong?</button>
        </div>
      </div>`;
    bindSuggestions();
    return;
  }
  chat.messages.forEach(addMessageEl);
}

function bindSuggestions() {
  document.querySelectorAll(".suggestions button").forEach((b) => {
    b.onclick = () => { input.value = b.textContent; send(); };
  });
}

// ---------- Status ----------
async function refreshStatus() {
  try {
    const s = await (await fetch("/api/status")).json();
    $("localDot").className = "dot " + (s.local.available ? "ok" : "bad");
    $("localText").textContent = s.local.available ? `Local: ${s.local.model}` : `Local: ${s.local.reason}`;
    $("cloudDot").className = "dot " + (s.cloud.available ? "ok" : "bad");
    $("cloudText").textContent = s.cloud.available ? `Cloud: ${s.cloud.model}` : `Cloud: ${s.cloud.reason}`;
  } catch {
    $("localText").textContent = "Server unreachable";
  }
}

// ---------- Live route preview while typing ----------
let previewTimer;
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
  sendBtn.disabled = !input.value.trim() && !controller;
  clearTimeout(previewTimer);
  if (!input.value.trim()) { preview.innerHTML = ""; return; }
  previewTimer = setTimeout(async () => {
    try {
      const history = (current()?.messages || []).filter((m) => m.content).map(({ role, content }) => ({ role, content }));
      const res = await fetch("/api/route", {
        method: "POST", headers: { "content-type": "application/json" },
        // strategy is heuristic-only here so typing never triggers a local-model call
        body: JSON.stringify({ messages: [...history, { role: "user", content: input.value }], mode, preview: true }),
      });
      const { decision } = await res.json();
      const side = decision.target === "local" ? "🖥 Local" : "☁ Cloud";
      preview.innerHTML = `Will likely use <span class="${decision.target}">${side}</span> — ${decision.why.join("; ")}`;
    } catch { preview.innerHTML = ""; }
  }, 350);
});

// ---------- Sending ----------
async function send() {
  const text = input.value.trim();
  if (!text || controller) return;

  let chat = current();
  if (!chat) {
    chat = { id: crypto.randomUUID(), title: text.slice(0, 40), messages: [] };
    chats.push(chat);
    currentId = chat.id;
  }
  const userMsg = { role: "user", content: text };
  chat.messages.push(userMsg);
  save(); renderList();
  addMessageEl(userMsg);
  input.value = ""; input.style.height = "auto"; preview.innerHTML = "";

  const history = chat.messages.filter((m) => m.content).map(({ role, content }) => ({ role, content }));
  const reply = { role: "assistant", content: "", notices: [] };
  chat.messages.push(reply);
  let view = addMessageEl(reply);
  view.bubble.classList.add("cursor");

  controller = new AbortController();
  sendBtn.textContent = "■"; sendBtn.classList.add("stop"); sendBtn.disabled = false;

  const rerender = () => {
    const next = addMessageEl(reply);
    view.wrap.replaceWith(next.wrap);
    view = next;
    view.bubble.classList.add("cursor");
  };

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: history, mode }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const event = /^event: (.*)$/m.exec(raw)?.[1];
        const data = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] || "{}");
        if (event === "route") { reply.route = data; reply.content = ""; rerender(); }
        else if (event === "notice") { reply.notices.push(data.message); rerender(); }
        else if (event === "delta") {
          reply.content += data.text;
          view.bubble.innerHTML = md(reply.content);
          messagesEl.scrollTop = messagesEl.scrollHeight;
        } else if (event === "error") { reply.error = data.message; }
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") reply.error = err.message;
  } finally {
    if (!reply.content && !reply.error) reply.error = "Stopped.";
    if (reply.error && !reply.content) { reply.content = ""; }
    const final = addMessageEl(reply);
    view.wrap.replaceWith(final.wrap);
    if (reply.error && reply.content) {
      const e = document.createElement("div"); e.className = "notice error"; e.textContent = reply.error;
      final.wrap.appendChild(e);
    }
    controller = null;
    sendBtn.textContent = "↑"; sendBtn.classList.remove("stop");
    sendBtn.disabled = !input.value.trim();
    save();
  }
}

// ---------- Wiring ----------
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  if (controller) controller.abort(); else send();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!controller) send(); }
});
$("newChat").onclick = () => { currentId = null; renderList(); renderChat(); input.focus(); };
$("toggleSidebar").onclick = () => $("sidebar").classList.toggle("hidden");
document.querySelectorAll(".mode button").forEach((b) => {
  b.onclick = () => {
    mode = b.dataset.mode;
    document.querySelectorAll(".mode button").forEach((x) => x.classList.toggle("active", x === b));
    input.dispatchEvent(new Event("input"));
  };
});

sendBtn.disabled = true;
renderList();
renderChat();
refreshStatus();
setInterval(refreshStatus, 15000);
