process.env.EMBEDDING_MODEL = "none";

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";

const { MemoryStore } = await import("../src/memory/store.ts");
const { mcpRouter } = await import("../src/mcp/http.ts");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "memo-mcp-"));
const store = new MemoryStore(dataDir);
const thread = store.createThread("Work");
const add = (day: string, user: string, assistant: string) =>
  store.addExchange({ threadId: thread.id, at: `${day}T10:00:00Z`, day, tz: "UTC", user, assistant, sources: [], searches: [] });
add("2025-11-03", "What's the best mechanical keyboard under $100?", "The Keychron V1 is the strongest pick.");
add("2025-11-10", "Cheapest managed Postgres hosting for a small SaaS?", `Neon and Supabase. ${"Detail. ".repeat(300)}`);
add("2025-11-11", "How do I center a div?", "Use flexbox.");

// The real client over a real port, so the tests cover the protocol as Claude Code or another client speaks it.
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use("/mcp", mcpRouter(store));
const listener = app.listen(0, "127.0.0.1");
await new Promise((resolve) => listener.once("listening", resolve));
const { port } = listener.address() as AddressInfo;
const client = new Client({ name: "test", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));

after(async () => {
  await client.close();
  listener.close();
  listener.closeAllConnections();
  await store.flush();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  return { isError: res.isError === true, data: res.structuredContent as any, text: (res.content as any)[0].text as string };
}

test("lists the tools and says which ones only read", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => [t.name, t.annotations?.readOnlyHint]),
    [["search_memory", true], ["get_conversation", true], ["save_memory", false]],
  );
});

test("search finds a conversation by its date", async () => {
  const { data } = await call("search_memory", { query: "What did I ask on 3 November 2025?", timezone: "UTC" });
  assert.deepEqual(data.matches.map((m: any) => m.day), ["2025-11-03"]);
  assert.deepEqual(data.noConversationOn, []);
});

test("search finds a conversation by topic, and get_conversation returns the answer it cut", async () => {
  const { data } = await call("search_memory", { query: "Postgres hosting pricing" });
  assert.equal(data.matches.length, 1);
  const [match] = data.matches;
  assert.equal(match.truncated, true);

  const whole = await call("get_conversation", { threadId: match.threadId });
  assert.equal(whole.data.title, "Work");
  const answer = whole.data.exchanges.find((e: any) => e.day === "2025-11-10").answer;
  assert.ok(answer.length > match.answer.length);
  assert.ok(answer.startsWith(match.answer));
});

test("search names a date that has no conversation", async () => {
  const { data } = await call("search_memory", { query: "What did I ask on 1 November 2025?", timezone: "UTC" });
  assert.equal(data.noConversationOn[0].from, "2025-11-01");
});

test("a saved memory is found again, by this server and after a restart", async () => {
  const saved = await call("save_memory", { question: "Which queue did we choose?", answer: "RabbitMQ, for its routing." });
  const { data } = await call("search_memory", { query: "RabbitMQ queue" });
  assert.deepEqual(data.matches.map((m: any) => m.threadId), [saved.data.threadId]);
  assert.equal(new MemoryStore(dataDir).threadExchanges(saved.data.threadId)[0]!.assistant, "RabbitMQ, for its routing.");
});

test("a day follows the timezone the caller gives", async () => {
  // These two zones are 25 hours apart, so their calendar days always differ.
  const [west, east] = await Promise.all(
    ["Pacific/Pago_Pago", "Pacific/Kiritimati"].map((timezone) =>
      call("save_memory", { question: `Note from ${timezone}`, answer: "Zone check.", timezone }),
    ),
  );
  assert.ok(west!.data.day < east!.data.day);
});

test("a wrong argument comes back as an error the model can read, and stores nothing", async () => {
  const before = store.allExchanges().length;
  const unknown = await call("save_memory", { question: "q", answer: "a", threadId: "nope" });
  assert.ok(unknown.isError);
  assert.match(unknown.text, /No conversation has the id "nope"/);
  assert.ok((await call("get_conversation", { threadId: "nope" })).isError);
  assert.ok((await call("save_memory", { question: "  ", answer: "a" })).isError);
  const zone = await call("search_memory", { query: "Postgres", timezone: "Mars/Olympus" });
  assert.ok(zone.isError);
  assert.match(zone.text, /IANA timezone/);
  assert.equal(store.allExchanges().length, before);
});

/** A raw request, since fetch does not let a caller set Host. */
function status(method: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1", port, path: "/mcp", method,
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      },
    );
    req.on("error", reject);
    req.end(method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) : undefined);
  });
}

test("a website cannot reach the memory", async () => {
  assert.equal(await status("POST", {}), 200);
  assert.equal(await status("POST", { Origin: `http://localhost:${port}` }), 200);
  assert.equal(await status("POST", { Origin: "https://evil.example" }), 403);
  assert.equal(await status("POST", { Origin: "null" }), 403);
  assert.equal(await status("POST", { Host: `evil.example:${port}` }), 403);
  assert.equal(await status("POST", { Host: "localhost.evil.example" }), 403);
});

test("GET and DELETE are refused, since there is no session", async () => {
  assert.equal(await status("GET", {}), 405);
  assert.equal(await status("DELETE", {}), 405);
});
