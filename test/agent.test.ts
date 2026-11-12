import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// An OpenAI-compatible mock: step 1 asks for two searches in parallel, step 2 answers with citations.
const requests: any[] = [];
const llmServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const json = JSON.parse(body);
    if (req.url!.endsWith("/embeddings")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3], index: 0 }], model: "m", object: "list" }));
    }
    requests.push(json);
    const hasToolResults = json.messages.some((m: any) => m.role === "tool");
    const chunks = hasToolResults
      ? [{ content: "Neon cut its storage price [1]; Supabase is unchanged [2]." }]
      : [
          { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "web_search", arguments: '{"query":"Neon pric' } }] },
          { tool_calls: [{ index: 0, function: { arguments: 'ing", "since":"2026-11-10"}' } }] },
          { tool_calls: [{ index: 1, id: "c2", type: "function", function: { name: "web_search", arguments: '{"query":"Supabase pricing"}' } }] },
        ];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const delta of chunks) {
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((r) => llmServer.listen(0, r));

process.env.EMBEDDING_MODEL = "none";
process.env.OPENAI_API_KEY = "test";
process.env.TAVILY_API_KEY = "test";
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(llmServer.address() as AddressInfo).port}/v1`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "memo-agent-"));

const searchCalls: any[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://api.tavily.com")) {
    const body = JSON.parse(String(init!.body));
    searchCalls.push(body);
    await new Promise((r) => setTimeout(r, 300));
    const vendor = body.query.split(" ")[0].toLowerCase();
    return new Response(
      JSON.stringify({ results: [{ title: `${vendor} pricing`, url: `https://${vendor}.com/pricing`, content: `${vendor} prices...` }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return realFetch(url, init);
};

const { MemoryStore } = await import("../src/memory/store.ts");
const { runTurn } = await import("../src/agent/agent.ts");

test("full turn: recall, parallel searches, cited answer, persisted memory", async () => {
  const store = new MemoryStore(process.env.DATA_DIR!);
  const old = store.createThread("old");
  store.addExchange({
    threadId: old.id,
    at: "2026-11-10T09:00:00Z",
    day: "2026-11-10",
    tz: "UTC",
    user: "Cheapest managed Postgres hosting?",
    assistant: "Neon at $19/mo and Supabase at $25/mo.",
    sources: [],
    searches: [],
  });

  const thread = store.createThread("new");
  const events: any[] = [];
  const ex = await runTurn(store, {
    threadId: thread.id,
    message: "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
    tz: "UTC",
    now: new Date("2026-11-13T10:00:00Z"),
    emit: (e) => events.push(e),
  });

  const memoryContext = requests[0].messages[1].content as string;
  assert.match(memoryContext, /"Last Tuesday" = Tue 10 Nov 2026/);
  assert.match(memoryContext, /Neon at \$19\/mo/);

  assert.equal(searchCalls.length, 2);
  assert.equal(searchCalls[0].start_date, "2026-11-10");
  const done = events.find((e) => e.type === "done");
  assert.ok(done.timings.searchMs < 550, `searches should run in parallel, took ${done.timings.searchMs}ms`);

  const toolMsgs = requests[1].messages.filter((m: any) => m.role === "tool");
  assert.match(toolMsgs[0].content, /^\[1\] neon pricing/);
  assert.match(toolMsgs[1].content, /^\[2\] supabase pricing/);

  assert.equal(ex.assistant, "Neon cut its storage price [1]; Supabase is unchanged [2].");
  assert.deepEqual(ex.sources.map((s) => s.url), ["https://neon.com/pricing", "https://supabase.com/pricing"]);
  assert.equal(store.threadExchanges(thread.id).length, 1);
  assert.ok(events.some((e) => e.type === "memory" && e.items[0].day === "Tue 10 Nov 2026"));

  llmServer.close();
});
