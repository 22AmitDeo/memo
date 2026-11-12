import { bm25Scores } from "./bm25.ts";
import { cosine, embed } from "./embeddings.ts";
import type { Exchange, MemoryStore } from "./store.ts";
import { extractDayRanges, type DayRange } from "./temporal.ts";

export interface RecalledItem {
  ex: Exchange;
  why: string[];
}

export interface Recall {
  /** Date references found in the message, already resolved to concrete days. */
  ranges: DayRange[];
  /** Ranges the user referred to that have no stored exchanges. Surfaced so the agent says so instead of guessing. */
  emptyRanges: DayRange[];
  items: RecalledItem[];
  totalExchanges: number;
  firstDay?: string;
}

const MAX_DATE_ITEMS = 12;
const MAX_TOPIC_ITEMS = 4;
const MIN_BM25 = 1.5;
const MIN_COSINE = 0.4;

/**
 * Decide which past exchanges the model should see for this turn. Runs before every model call, so
 * memory needs no tool and no extra LLM round-trip: one embedding call (~100ms, optional) and local scoring.
 *
 * Two independent signals, unioned:
 *  - temporal: the user named a day ("on 3 November", "last Tuesday") → everything from that day;
 *  - topical: hybrid BM25 + embedding similarity ("Postgres hosting", "those CRM tools") → the best few matches.
 */
export async function recall(
  store: MemoryStore,
  input: { message: string; previousUserMessage?: string; now: Date; tz: string; excludeIds: Set<string> },
): Promise<Recall> {
  const all = store.allExchanges();
  const pool = all.filter((e) => !input.excludeIds.has(e.id));
  const ranges = extractDayRanges(input.message, input.now, input.tz);
  const firstDay = all.reduce<string | undefined>((min, e) => (!min || e.day < min ? e.day : min), undefined);
  const base = { ranges, totalExchanges: all.length, firstDay };
  if (!pool.length) return { ...base, emptyRanges: ranges, items: [] };

  // Follow-ups ("has any of them changed?") carry their topic in the previous message.
  const query = [input.message, input.previousUserMessage].filter(Boolean).join("\n");
  const relevance = await scoreRelevance(query, pool);

  const inRange = (e: Exchange, r: DayRange) => e.day >= r.from && e.day <= r.to;
  const emptyRanges = ranges.filter((r) => !all.some((e) => inRange(e, r)));

  let dated = pool.filter((e) => ranges.some((r) => inRange(e, r)));
  if (dated.length > MAX_DATE_ITEMS) {
    dated = [...dated].sort((a, b) => relevance.get(b.id)!.rank - relevance.get(a.id)!.rank).slice(0, MAX_DATE_ITEMS);
  }
  const items: RecalledItem[] = dated.map((ex) => ({
    ex,
    why: [`date: "${ranges.find((r) => inRange(ex, r))!.phrase}"`],
  }));

  const datedIds = new Set(dated.map((e) => e.id));
  const topical = pool
    .filter((e) => !datedIds.has(e.id) && relevance.get(e.id)!.passes)
    .sort((a, b) => relevance.get(b.id)!.rank - relevance.get(a.id)!.rank)
    .slice(0, MAX_TOPIC_ITEMS);
  for (const ex of topical) items.push({ ex, why: relevance.get(ex.id)!.why });

  items.sort((a, b) => a.ex.at.localeCompare(b.ex.at));
  return { ...base, emptyRanges, items };
}

interface Relevance {
  rank: number;
  passes: boolean;
  why: string[];
}

async function scoreRelevance(query: string, pool: readonly Exchange[]): Promise<Map<string, Relevance>> {
  const keyword = bm25Scores(
    query,
    pool.map((e) => `${e.user}\n${e.user}\n${e.assistant.slice(0, 1500)}`),
  );
  const qVec = pool.some((e) => e.embedding) ? await embed(query) : null;
  const semantic = pool.map((e) => (qVec && e.embedding ? cosine(qVec, e.embedding) : 0));

  // Reciprocal-rank fusion: robust to the two signals living on different scales.
  const rrf = (scores: number[]) => {
    const order = scores.map((s, i) => [s, i] as const).sort((a, b) => b[0] - a[0]);
    const out = new Array<number>(scores.length).fill(0);
    order.forEach(([s, i], rank) => (out[i] = s > 0 ? 1 / (60 + rank) : 0));
    return out;
  };
  const kr = rrf(keyword);
  const sr = rrf(semantic);

  const out = new Map<string, Relevance>();
  pool.forEach((e, i) => {
    const why: string[] = [];
    if (keyword[i]! >= MIN_BM25) why.push("keywords");
    if (semantic[i]! >= MIN_COSINE) why.push(`semantic ${semantic[i]!.toFixed(2)}`);
    out.set(e.id, { rank: kr[i]! + sr[i]!, passes: why.length > 0, why });
  });
  return out;
}
