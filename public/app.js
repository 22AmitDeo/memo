const $ = (sel) => document.querySelector(sel);
const log = $("#log");
const input = $("#input");
const form = $("#composer");
const sendBtn = $("#send");
const stopBtn = $("#stop");
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

let threadId = new URLSearchParams(location.search).get("t");
let controller = null;

marked.setOptions({ gfm: true, breaks: false });

// ---------- rendering ----------

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function hostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Markdown → sanitized HTML, with [n] / [1, 2] turned into links to the numbered sources. */
function renderMarkdown(md, sources) {
  const byN = new Map(sources.map((s) => [s.n, s]));
  const linked = md.replace(/\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g, (whole, list) => {
    const parts = list.split(",").map((x) => byN.get(Number(x.trim())));
    if (parts.some((p) => !p)) return whole;
    return parts
      .map((s) => `<a class="cite" href="${encodeURI(s.url)}" target="_blank" rel="noopener" title="${escapeAttr(s.title)}">${s.n}</a>`)
      .join("");
  });
  return DOMPurify.sanitize(marked.parse(linked), { ADD_ATTR: ["target"] });
}

function escapeAttr(s) {
  return String(s).replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c]);
}

function addUser(text) {
  const row = el("div", "msg user");
  row.append(el("div", "bubble", text));
  log.append(row);
}

function addAssistant() {
  const row = el("div", "msg assistant");
  const activity = el("div", "activity");
  const body = el("div", "body");
  const sources = el("div", "sources");
  const meta = el("div", "meta");
  row.append(activity, body, sources, meta);
  log.append(row);
  return { row, activity, body, sources, meta };
}

function renderSources(container, sources) {
  container.replaceChildren(
    ...sources.map((s) => {
      const a = el("a");
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.title = s.title;
      a.append(el("b", "", String(s.n)), document.createTextNode(`${hostname(s.url)} · ${s.title}`));
      return a;
    }),
  );
}

function scrollToEnd() {
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 160;
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

// ---------- threads ----------

async function loadThreads() {
  const threads = await fetch("/api/threads").then((r) => r.json());
  const nav = $("#threads");
  nav.replaceChildren(
    ...threads.map((t) => {
      const item = el("div", `thread${t.id === threadId ? " active" : ""}`);
      item.append(el("span", "", t.title));
      const del = el("button", "del", "×");
      del.title = "Delete conversation";
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm("Delete this conversation and forget it?")) return;
        await fetch(`/api/threads/${t.id}`, { method: "DELETE" });
        if (t.id === threadId) openThread(null);
        loadThreads();
      };
      item.append(del);
      item.onclick = () => openThread(t.id);
      return item;
    }),
  );
}

async function openThread(id) {
  if (controller) controller.abort();
  threadId = id;
  history.replaceState(null, "", id ? `?t=${id}` : "/");
  log.replaceChildren();
  if (!id) {
    log.append(emptyState);
    loadThreads();
    return;
  }
  const res = await fetch(`/api/threads/${id}`);
  if (!res.ok) return openThread(null);
  const { messages } = await res.json();
  for (const m of messages) {
    addUser(m.user);
    const a = addAssistant();
    a.body.innerHTML = renderMarkdown(m.assistant, m.sources);
    renderSources(a.sources, m.sources);
    a.meta.textContent = new Date(m.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  }
  log.scrollTop = log.scrollHeight;
  loadThreads();
}

// ---------- chat ----------

async function send(text) {
  $("#empty")?.remove();
  addUser(text);
  const a = addAssistant();
  const steps = new Map();
  const sources = new Map();
  let answer = "";
  let frame = 0;
  const paint = () => {
    frame = 0;
    a.body.innerHTML = renderMarkdown(answer, [...sources.values()]);
    scrollToEnd();
  };
  const thinking = el("div", "step pending", "Thinking…");
  a.activity.append(thinking);
  scrollToEnd();

  setBusy(true);
  controller = new AbortController();
  let searches = 0;
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId, message: text, tz }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!line.startsWith("data: ")) continue;
        const ev = JSON.parse(line.slice(6));

        if (ev.type === "thread") {
          if (threadId !== ev.thread.id) {
            threadId = ev.thread.id;
            history.replaceState(null, "", `?t=${threadId}`);
            loadThreads();
          }
        } else if (ev.type === "memory") {
          thinking.remove();
          for (const m of ev.items) {
            const s = el("div", "step done", `Recalled ${m.day}: “${m.user.length > 70 ? m.user.slice(0, 67) + "…" : m.user}”`);
            a.activity.append(s);
          }
          for (const phrase of ev.missing) a.activity.append(el("div", "step fail", `No conversation found for “${phrase}”`));
        } else if (ev.type === "search") {
          thinking.remove();
          searches++;
          const s = el("div", "step pending", `Searching “${ev.query}”${ev.since ? ` since ${ev.since}` : ""}`);
          steps.set(ev.id, s);
          a.activity.append(s);
        } else if (ev.type === "search_done") {
          const s = steps.get(ev.id);
          if (s) {
            s.className = `step ${ev.error ? "fail" : "done"}`;
            s.textContent += ev.error ? ` failed` : ` · ${ev.sources.length} results`;
          }
          for (const src of ev.sources) sources.set(src.n, src);
        } else if (ev.type === "delta") {
          thinking.remove();
          answer += ev.text;
          if (!frame) frame = requestAnimationFrame(paint);
        } else if (ev.type === "done") {
          cancelAnimationFrame(frame);
          a.body.innerHTML = renderMarkdown(answer, ev.sources);
          renderSources(a.sources, ev.sources);
          const secs = (ev.timings.totalMs / 1000).toFixed(1);
          a.meta.textContent = `${searches ? `${searches} search${searches > 1 ? "es" : ""} · ` : ""}${secs}s`;
        } else if (ev.type === "error") {
          throw new Error(ev.message);
        }
      }
    }
  } catch (err) {
    thinking.remove();
    if (err.name === "AbortError") {
      a.meta.textContent = "Stopped.";
    } else {
      a.row.classList.add("error");
      a.body.textContent = err.message;
    }
  } finally {
    controller = null;
    setBusy(false);
    scrollToEnd();
  }
}

function setBusy(busy) {
  sendBtn.hidden = busy;
  stopBtn.hidden = !busy;
  input.disabled = busy;
  if (!busy) input.focus();
}

// ---------- wiring ----------

const emptyState = $("#empty");

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || controller) return;
  input.value = "";
  autosize();
  send(text);
});

input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    form.requestSubmit();
  }
});

function autosize() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  input.style.overflowY = input.scrollHeight > 200 ? "auto" : "hidden";
}
input.addEventListener("input", autosize);
autosize();

stopBtn.addEventListener("click", () => controller?.abort());
$("#new-chat").addEventListener("click", () => openThread(null));
for (const b of document.querySelectorAll("#examples button")) {
  b.addEventListener("click", () => {
    input.value = b.textContent;
    form.requestSubmit();
  });
}

fetch("/api/health")
  .then((r) => r.json())
  .then((h) => {
    $("#model-info").textContent = `Model: ${h.model}`;
    if (!h.ok) {
      const banner = $("#banner");
      banner.hidden = false;
      banner.textContent = `Missing ${h.missingKeys.join(", ")}. Copy .env.example to .env, add the keys, and restart.`;
    }
  });

openThread(threadId);
