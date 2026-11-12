# Memo: design

**Run:** `npm install`, copy `.env.example` to `.env` (OpenAI + Tavily keys), `npm run dev`, open http://localhost:3000.
`npm run seed` builds a few days of real, backdated history so memory questions can be tried at once. `npm test` runs offline.

## The problem as I read it

All three sample questions point at a *past conversation by date* and then ask what has *changed since*. So "chat + web search" is the easy half. The hard half is: (1) work out which day "last Tuesday" means for *this* user, (2) find what was said that day, (3) never invent a conversation that didn't happen, and (4) re-check the old claims against fresh, cited evidence. The architecture is built around that, while staying fast.

## How a turn works

```
browser (sends IANA timezone) ──POST /api/chat──► SSE stream of events
  1. recall (local, ~1 ms + optional ~100 ms embedding)
       temporal: chrono-node → "last Tuesday" = Tue 10 Nov 2026 (user's tz, biased to the past)
       topical:  BM25 + embedding cosine, fused by reciprocal rank; follow-ups borrow the previous message's topic
       → memory block: matched exchanges with exact dates + "no conversation stored for <date>"
  2. model loop (≤4 steps, streamed): system prompt + memory + last 6 exchanges of this thread
       web_search calls from one step run in parallel; sources deduped by URL into one [n] space
  3. persist {user, answer, cited sources, searches, day-in-user-tz}; embed in the background
```

The UI shows each stage as it happens: recalled conversations, missing dates, every search and its result count, then streamed text with `[n]` citation links.

## Why it is built this way

- **Memory is context, not a tool.** The brief allows one tool. Recall runs before the first model call, so the model can't forget to check memory and we save a full LLM round-trip (1–2 s). The cost is a few hundred bounded tokens per turn.
- **Dates are resolved in code, not by the model.** LLMs often get weekday arithmetic wrong. A deterministic parser, unit-tested on the brief's phrasings, uses the browser's timezone (00:15 Friday in India is still Thursday in UTC). The model is given resolved labels such as "Tue 10 Nov 2026" and is told not to recompute them.
- **Honest misses are part of the design.** If the user names a day with no stored history, recall says so outright. The prompt then makes the agent say "I have no record of 3 Nov" and ask for the missing detail ("which five tools?") instead of making one up.
- **Store raw answers with their sources, not summaries.** "Is it still correct?" needs the exact old claims (Neon $19/mo) and where they came from. The agent re-verifies each claim (`since=<old date>` for news, plus the live pricing page) and gives a verdict per claim: still correct / changed (old → new) / couldn't verify.
- **Speed comes from structure:** no planner or router LLM call, all searches go in the first step and run in parallel, responses stream, a 10-minute search cache makes follow-ups instant, and the step count is capped (the last step is forced to answer).
- **Answer quality is set in the prompt:** answer first and concisely, search anything that changes, prefer primary sources (with a `domains` filter), cite every claim, and say "couldn't verify" rather than guess.
- **Small, portable stack:** a hand-written loop over Chat Completions works with any OpenAI-compatible endpoint (`OPENAI_BASE_URL`). Tavily returns LLM-ready snippets with date filters. Memory is a single JSON file, which scans in under a millisecond at personal scale and needs no native modules. Vanilla JS UI, so there's no build step.

## Considered and rejected

| Option | Why not |
|---|---|
| Memory as a second tool (`recall(date, topic)`) | Breaks the one-tool rule, adds a round-trip, and models sometimes skip it |
| Whole history in context | Cost and latency grow without limit; relevant turns get drowned out |
| LLM query-rewrite / date-parse pre-step | Adds 0.5–1 s to every turn for something code does exactly |
| Summarised "facts" memory only | Lossy; drops the exact numbers that "still correct?" needs |
| Provider built-in search (OpenAI web search, Perplexity) | Less control over recency filters, citation numbering and model choice |
| LangChain / AI SDK agents | The loop is ~100 lines; owning it keeps streaming, parallelism and failures explicit |
| SQLite / vector DB | Native-module install pain and no benefit at this scale; the store interface is narrow so it's easy to swap later |

## With another week

1. **Eval harness first:** multi-session scripts with a simulated clock (the seed script already backdates `now`), LLM-judged correctness and citation faithfulness, p50/p95 latency. Then tune prompts and recall thresholds against numbers, not vibes.
2. **Claim extraction at write time:** store `(entity, attribute, value, as-of, source)` so "what changed?" becomes a precise diff. This also allows watchlists ("tell me if Neon changes pricing") using scheduled re-checks.
3. **Page extraction** (Tavily extract / fetch) when snippets lack the exact number, especially for pricing pages.
4. **Model routing:** a small model for turns that need no search; a stronger one for multi-entity comparisons.
5. **Multi-user:** auth, SQLite or Postgres with pgvector, and a rolling summary for very long threads.
