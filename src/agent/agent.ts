import type OpenAI from "openai";
import { config } from "../config.ts";
import { embed, exchangeText } from "../memory/embeddings.ts";
import { recall } from "../memory/recall.ts";
import type { Exchange, MemoryStore, SourceRef } from "../memory/store.ts";
import { webSearch, webSearchTool, type SearchArgs } from "../tools/webSearch.ts";
import { dayKey, dayLabel } from "../util/time.ts";
import { llm } from "./llm.ts";
import { memoryPrompt, systemPrompt } from "./prompt.ts";

type Msg = OpenAI.Chat.Completions.ChatCompletionMessageParam;

export type AgentEvent =
  | { type: "memory"; items: { day: string; user: string }[]; missing: string[] }
  | { type: "search"; id: string; query: string; since?: string }
  | { type: "search_done"; id: string; sources: SourceRef[]; error?: string }
  | { type: "delta"; text: string }
  | { type: "done"; exchangeId: string; sources: SourceRef[]; timings: Record<string, number> };

export interface TurnInput {
  threadId: string;
  message: string;
  tz: string;
  now?: Date;
  signal?: AbortSignal;
  emit: (e: AgentEvent) => void;
}

/**
 * One user turn:
 *   1. assemble context: recent thread messages verbatim + recalled long-term memory (no LLM call)
 *   2. stream the model; when it calls web_search, run every call of that step in parallel and loop
 *   3. persist the exchange, then embed it in the background for future recall
 */
export async function runTurn(store: MemoryStore, input: TurnInput): Promise<Exchange> {
  const t0 = Date.now();
  const now = input.now ?? new Date();
  const { emit, signal, tz } = input;
  const timings: Record<string, number> = {};

  const history = store.threadExchanges(input.threadId).slice(-Math.floor(config.agent.threadWindow / 2));
  const memory = await recall(store, {
    message: input.message,
    previousUserMessage: history.at(-1)?.user,
    now,
    tz,
    excludeIds: new Set(history.map((e) => e.id)),
  });
  timings.recallMs = Date.now() - t0;
  if (memory.items.length || memory.emptyRanges.length) {
    emit({
      type: "memory",
      items: memory.items.map((i) => ({ day: dayLabel(i.ex.day), user: i.ex.user })),
      missing: memory.emptyRanges.map((r) => r.phrase),
    });
  }

  const messages: Msg[] = [
    { role: "system", content: systemPrompt(now, tz) },
    { role: "system", content: memoryPrompt(memory, tz) },
    ...history.flatMap((e): Msg[] => [
      { role: "user", content: e.user },
      { role: "assistant", content: withSourceList(e.assistant, e.sources) },
    ]),
    { role: "user", content: input.message },
  ];

  const sources = new Map<string, SourceRef>();
  const searches: string[] = [];
  let answer = "";

  for (let step = 0; step < config.agent.maxSteps; step++) {
    const lastStep = step === config.agent.maxSteps - 1;
    const stream = await llm.chat.completions.create(
      {
        model: config.openai.model,
        messages,
        tools: [webSearchTool],
        tool_choice: lastStep ? "none" : "auto",
        parallel_tool_calls: true,
        temperature: 0.3,
        stream: true,
      },
      { signal },
    );

    let text = "";
    const calls: { id: string; name: string; args: string }[] = [];
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        if (timings.firstTokenMs === undefined) timings.firstTokenMs = Date.now() - t0;
        text += delta.content;
        emit({ type: "delta", text: delta.content });
      }
      for (const tc of delta.tool_calls ?? []) {
        const slot = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.args += tc.function.arguments;
      }
    }
    answer += text;
    if (!calls.length) break;

    messages.push({
      role: "assistant",
      content: text || null,
      tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.args } })),
    });
    const ts = Date.now();
    const results = await Promise.all(calls.map((c) => runToolCall(c, sources, searches, emit, signal)));
    timings.searchMs = (timings.searchMs ?? 0) + (Date.now() - ts);
    calls.forEach((c, i) => messages.push({ role: "tool", tool_call_id: c.id, content: results[i]! }));
  }

  const cited = citedSources(answer, sources);
  timings.totalMs = Date.now() - t0;
  const exchange = store.addExchange({
    threadId: input.threadId,
    at: now.toISOString(),
    day: dayKey(now, tz),
    tz,
    user: input.message,
    assistant: answer,
    sources: cited,
    searches,
  });
  emit({ type: "done", exchangeId: exchange.id, sources: cited, timings });

  void embed(exchangeText(exchange.user, exchange.assistant)).then((v) => v && store.setEmbedding(exchange.id, v));
  return exchange;
}

async function runToolCall(
  call: { id: string; name: string; args: string },
  sources: Map<string, SourceRef>,
  searches: string[],
  emit: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<string> {
  let args: SearchArgs;
  try {
    args = JSON.parse(call.args || "{}") as SearchArgs;
  } catch {
    return "Error: invalid JSON arguments. Retry with valid arguments.";
  }
  if (call.name !== webSearchTool.function.name || !args.query?.trim()) return "Error: unknown tool or empty query.";

  searches.push(args.query);
  emit({ type: "search", id: call.id, query: args.query, since: args.since });
  try {
    const hits = await webSearch(args, signal);
    const refs = hits.map((h) => {
      // Number sources per turn and dedupe by URL so parallel searches share one citation space.
      let ref = sources.get(h.url);
      if (!ref) {
        ref = { n: sources.size + 1, title: h.title, url: h.url, publishedDate: h.publishedDate };
        sources.set(h.url, ref);
      }
      return { ref, hit: h };
    });
    emit({ type: "search_done", id: call.id, sources: refs.map((r) => r.ref) });
    if (!refs.length) return `No results for "${args.query}". Try a different or broader query.`;
    return refs
      .map(({ ref, hit }) => {
        const date = hit.publishedDate ? ` (published ${hit.publishedDate.slice(0, 10)})` : "";
        return `[${ref.n}] ${hit.title}${date}\nURL: ${hit.url}\n${hit.content}`;
      })
      .join("\n\n");
  } catch (err) {
    const message = (err as Error).message;
    emit({ type: "search_done", id: call.id, sources: [], error: message });
    return `Search failed: ${message}. Answer from other results if possible, and tell the user what you couldn't verify.`;
  }
}

function citedSources(answer: string, sources: Map<string, SourceRef>): SourceRef[] {
  const used = new Set<number>();
  for (const m of answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) for (const n of m[1]!.split(",")) used.add(Number(n));
  return [...sources.values()].filter((s) => used.has(s.n)).sort((a, b) => a.n - b.n);
}

function withSourceList(answer: string, sources: SourceRef[]): string {
  if (!sources.length) return answer;
  return `${answer}\n\n(Sources for the answer above: ${sources.map((s) => `[${s.n}] ${s.url}`).join("; ")})`;
}
