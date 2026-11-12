import assert from "node:assert/strict";
import { test } from "node:test";
import { extractDayRanges } from "../src/memory/temporal.ts";

// Friday 13 Nov 2026, 00:15 in India; still Thursday 12 Nov in UTC.
const NOW = new Date("2026-11-12T18:45:00Z");
const TZ = "Asia/Kolkata";
const days = (text: string, tz = TZ) => extractDayRanges(text, NOW, tz).map((r) => [r.from, r.to]);

test("examples from the brief resolve to the right past days", () => {
  assert.deepEqual(days("On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any changed since?"), [["2026-11-09", "2026-11-09"]]);
  assert.deepEqual(days("What did I ask you on 3 November? Is your answer still correct today?"), [["2026-11-03", "2026-11-03"]]);
  assert.deepEqual(days("Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?"), [["2026-11-10", "2026-11-10"]]);
});

test("uses the user's timezone, not the server's", () => {
  assert.deepEqual(days("what did we discuss yesterday", "Asia/Kolkata"), [["2026-11-12", "2026-11-12"]]);
  assert.deepEqual(days("what did we discuss yesterday", "America/New_York"), [["2026-11-11", "2026-11-11"]]);
});

test("ambiguous references resolve to the past", () => {
  assert.deepEqual(days("what did I ask on Friday?"), [["2026-11-06", "2026-11-06"]]);
  assert.deepEqual(days("what did I ask on Thursday?"), [["2026-11-12", "2026-11-12"]]);
  assert.deepEqual(days("we spoke on 20 November"), [["2025-11-20", "2025-11-20"]]);
});

test("periods expand to ranges", () => {
  assert.deepEqual(days("what did we cover last week?"), [["2026-11-02", "2026-11-08"]]);
  assert.deepEqual(days("anything this week?"), [["2026-11-09", "2026-11-13"]]);
  assert.deepEqual(days("in October we discussed laptops"), [["2026-10-01", "2026-10-31"]]);
  assert.deepEqual(days("since Monday"), [["2026-11-09", "2026-11-13"]]);
});

test("no false positives on plain questions", () => {
  assert.deepEqual(days("compare 5 CRM tools for a 20-person team"), []);
  assert.deepEqual(days("what is the latest Node.js version right now?"), []);
});
