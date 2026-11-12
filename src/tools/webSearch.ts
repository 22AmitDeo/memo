import { config } from "../config.ts";

export interface SearchArgs {
  query: string;
  /** Only return pages published/updated on or after this date (YYYY-MM-DD). */
  since?: string;
  topic?: "general" | "news";
  depth?: "basic" | "advanced";
  domains?: string[];
}

export interface SearchHit {
  title: string;
  url: string;
  content: string;
  publishedDate?: string;
  score?: number;
}

/** Tool definition exposed to the model. The descriptions are prompts: they steer how it searches. */
export const webSearchTool = {
  type: "function" as const,
  function: {
    name: "web_search",
    description:
      "Search the live web. Use for anything that may have changed since your training data: prices, releases, versions, " +
      "news, people in roles, availability, schedules. Issue several calls in parallel when comparing multiple entities " +
      "(one focused query per entity beats one vague query). Results are numbered sources you must cite as [n].",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Specific keyword query, like a skilled human would type. Include product names and the aspect you need " +
            "(e.g. 'Neon Postgres pricing changes November 2026'), not a full question.",
        },
        since: {
          type: "string",
          description:
            "Optional YYYY-MM-DD. Restrict to content published on/after this date. Use it for 'what changed since X' questions.",
        },
        topic: {
          type: "string",
          enum: ["general", "news"],
          description: "'news' for recent events and announcements; 'general' (default) for docs, pricing pages, reference.",
        },
        depth: {
          type: "string",
          enum: ["basic", "advanced"],
          description:
            "'basic' (default, fast). 'advanced' when you need precise details buried in a page, such as exact pricing tiers or spec numbers.",
        },
        domains: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of domains to restrict to, e.g. ['neon.tech'] to read an official pricing page.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; hits: SearchHit[] }>();

function cacheKey(a: SearchArgs): string {
  return JSON.stringify([a.query.trim().toLowerCase(), a.since, a.topic, a.depth, [...(a.domains ?? [])].sort()]);
}

export async function webSearch(args: SearchArgs, signal?: AbortSignal): Promise<SearchHit[]> {
  if (!config.tavily.apiKey) throw new Error("TAVILY_API_KEY is not set");

  const key = cacheKey(args);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.hits;

  const body: Record<string, unknown> = {
    query: args.query,
    topic: args.topic ?? "general",
    search_depth: args.depth ?? "basic",
    max_results: 6,
    include_answer: false,
    include_raw_content: false,
  };
  if (args.domains?.length) body.include_domains = args.domains;
  if (args.since && /^\d{4}-\d{2}-\d{2}$/.test(args.since)) body.start_date = args.since;

  let hits: SearchHit[];
  try {
    hits = await callTavily(body, signal);
  } catch (err) {
    // A date filter can be rejected or over-constrain to zero results; degrade to an unfiltered search rather than fail the turn.
    if (!body.start_date || signal?.aborted) throw err;
    delete body.start_date;
    hits = await callTavily(body, signal);
  }
  if (hits.length === 0 && body.start_date) {
    delete body.start_date;
    hits = await callTavily(body, signal);
  }

  cache.set(key, { at: Date.now(), hits });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return hits;
}

async function callTavily(body: Record<string, unknown>, signal?: AbortSignal): Promise<SearchHit[]> {
  const timeout = AbortSignal.timeout(15_000);
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.tavily.apiKey}` },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Search failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    results?: { title?: string; url: string; content?: string; published_date?: string; score?: number }[];
  };
  return (data.results ?? []).map((r) => ({
    title: r.title?.trim() || r.url,
    url: r.url,
    content: (r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 1500),
    publishedDate: r.published_date,
    score: r.score,
  }));
}
