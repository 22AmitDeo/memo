import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTurn, type AgentEvent } from "./agent/agent.ts";
import { config, missingKeys } from "./config.ts";
import { localOnly } from "./localOnly.ts";
import { mcpRouter } from "./mcp/http.ts";
import { MemoryStore } from "./memory/store.ts";
import { safeTimeZone } from "./util/time.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const store = new MemoryStore(config.dataDir);
const busyThreads = new Set<string>();

const app = express();
app.use(localOnly);
app.use(express.json({ limit: "1mb" }));
app.use("/mcp", mcpRouter(store));
app.use(express.static(path.join(root, "public")));
const modules = path.join(root, "node_modules");
app.get("/vendor/marked.js", (_req, res) => res.sendFile(path.join(modules, "marked/lib/marked.umd.js")));
app.get("/vendor/purify.js", (_req, res) => res.sendFile(path.join(modules, "dompurify/dist/purify.min.js")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: missingKeys().length === 0, missingKeys: missingKeys(), model: config.openai.model });
});

app.get("/api/threads", (_req, res) => {
  res.json(store.listThreads());
});

app.get("/api/threads/:id", (req, res) => {
  const thread = store.getThread(req.params.id);
  if (!thread) return void res.status(404).json({ error: "Thread not found" });
  const messages = store.threadExchanges(thread.id).map(({ embedding: _e, ...rest }) => rest);
  res.json({ thread, messages });
});

app.delete("/api/threads/:id", (req, res) => {
  store.deleteThread(req.params.id);
  res.status(204).end();
});

app.post("/api/chat", async (req, res) => {
  const message = String(req.body?.message ?? "").trim();
  const tz = safeTimeZone(req.body?.tz);
  if (!message) return void res.status(400).json({ error: "Empty message" });
  const missing = missingKeys();
  if (missing.length) return void res.status(500).json({ error: `Missing ${missing.join(", ")} in .env` });

  let thread = req.body?.threadId ? store.getThread(String(req.body.threadId)) : undefined;
  if (!thread) thread = store.createThread(message.length > 60 ? `${message.slice(0, 57)}…` : message);
  if (busyThreads.has(thread.id)) return void res.status(409).json({ error: "This thread is already answering" });
  busyThreads.add(thread.id);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (e: AgentEvent | { type: "thread"; thread: unknown } | { type: "error"; message: string }) =>
    res.write(`data: ${JSON.stringify(e)}\n\n`);
  send({ type: "thread", thread });

  // Stop the model and in-flight searches if the user closes the tab or hits Stop.
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  try {
    await runTurn(store, { threadId: thread.id, message, tz, signal: abort.signal, emit: send });
  } catch (err) {
    if (!abort.signal.aborted) {
      console.error("[chat] turn failed:", err);
      send({ type: "error", message: friendlyError(err) });
    }
  } finally {
    busyThreads.delete(thread.id);
    res.end();
  }
});

function friendlyError(err: unknown): string {
  const e = err as { status?: number; message?: string };
  if (e.status === 401) return "The model API rejected the key. Check OPENAI_API_KEY.";
  if (e.status === 429) return "Rate limited by the model API. Try again in a moment.";
  if (e.status === 404) return `Model "${config.openai.model}" is not available. Set OPENAI_MODEL in .env.`;
  return e.message ?? "Something went wrong.";
}

// Loopback only, so other devices on the network cannot connect at all.
app.listen(config.port, "127.0.0.1", () => {
  const missing = missingKeys();
  console.log(`Memo running at http://localhost:${config.port}  (model: ${config.openai.model})`);
  console.log(`MCP endpoint at http://localhost:${config.port}/mcp`);
  if (missing.length) console.warn(`Missing ${missing.join(", ")}: copy .env.example to .env and fill them in.`);
});
