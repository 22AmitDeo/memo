import "dotenv/config";
import path from "node:path";

function optional(name: string, fallback: string): string {
  const v = process.env[name]?.trim();
  return v ? v : fallback;
}

export const config = {
  port: Number(optional("PORT", "3000")),
  dataDir: path.resolve(optional("DATA_DIR", "./data")),
  openai: {
    apiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
    baseURL: process.env.OPENAI_BASE_URL?.trim() || undefined,
    model: optional("OPENAI_MODEL", "gpt-4.1"),
    embeddingModel: optional("EMBEDDING_MODEL", "text-embedding-3-small"),
  },
  tavily: {
    apiKey: process.env.TAVILY_API_KEY?.trim() ?? "",
  },
  agent: {
    /** Max model round-trips per user turn (each may fan out several parallel searches). */
    maxSteps: 4,
    /** Recent messages from the current thread sent verbatim. Older context comes from memory recall. */
    threadWindow: 12,
  },
} as const;

export function missingKeys(): string[] {
  const missing: string[] = [];
  if (!config.openai.apiKey) missing.push("OPENAI_API_KEY");
  if (!config.tavily.apiKey) missing.push("TAVILY_API_KEY");
  return missing;
}
