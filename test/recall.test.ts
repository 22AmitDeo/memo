process.env.EMBEDDING_MODEL = "none";

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { MemoryStore } = await import("../src/memory/store.ts");
const { recall } = await import("../src/memory/recall.ts");

const NOW = new Date("2026-11-13T06:00:00Z");
const TZ = "UTC";

function fixture() {
  const store = new MemoryStore(fs.mkdtempSync(path.join(os.tmpdir(), "memo-test-")));
  const t = store.createThread("history");
  const add = (day: string, user: string, assistant: string) =>
    store.addExchange({ threadId: t.id, at: `${day}T10:00:00Z`, day, tz: TZ, user, assistant, sources: [], searches: [] });
  add("2026-11-03", "What's the best mechanical keyboard under $100?", "The Keychron V1 is the strongest pick...");
  add("2026-11-09", "Shortlist 5 CRM tools for a 20-person sales team", "HubSpot, Pipedrive, Salesforce Starter, Zoho CRM, Close...");
  add("2026-11-10", "Cheapest managed Postgres hosting for a small SaaS?", "Neon and Supabase have the cheapest entry tiers; RDS...");
  add("2026-11-11", "How do I center a div?", "Use flexbox: display:flex; justify-content:center...");
  return store;
}

test("date reference pulls that day's exchanges", async () => {
  const r = await recall(fixture(), { message: "What did I ask you on 3 November?", now: NOW, tz: TZ, excludeIds: new Set() });
  assert.deepEqual(r.items.map((i) => i.ex.day), ["2026-11-03"]);
  assert.deepEqual(r.emptyRanges, []);
});

test("topic recall finds the right conversation without a date", async () => {
  const r = await recall(fixture(), { message: "Has Postgres hosting pricing changed?", now: NOW, tz: TZ, excludeIds: new Set() });
  assert.deepEqual(r.items.map((i) => i.ex.day), ["2026-11-10"]);
});

test("follow-ups inherit the topic of the previous message", async () => {
  const r = await recall(fixture(), {
    message: "Has any of them changed since?",
    previousUserMessage: "Remember those CRM tools?",
    now: NOW,
    tz: TZ,
    excludeIds: new Set(),
  });
  assert.ok(r.items.some((i) => i.ex.day === "2026-11-09"));
});

test("a referenced day with no history is reported, not invented", async () => {
  const r = await recall(fixture(), { message: "What did I ask you on 1 November?", now: NOW, tz: TZ, excludeIds: new Set() });
  assert.equal(r.emptyRanges.length, 1);
  assert.equal(r.emptyRanges[0]!.from, "2026-11-01");
  assert.ok(!r.items.some((i) => i.why.some((w) => w.startsWith("date"))));
});

test("unrelated questions recall nothing", async () => {
  const r = await recall(fixture(), { message: "Explain how photosynthesis works", now: NOW, tz: TZ, excludeIds: new Set() });
  assert.deepEqual(r.items, []);
});
