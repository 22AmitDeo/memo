import { config } from "../config.ts";
import { llm } from "../agent/llm.ts";

export const embeddingsEnabled = config.openai.embeddingModel.toLowerCase() !== "none";

/** Returns null instead of throwing: semantic recall is an enhancement, never a reason to fail a turn. */
export async function embed(text: string): Promise<number[] | null> {
  if (!embeddingsEnabled || !text.trim()) return null;
  try {
    const res = await llm.embeddings.create(
      { model: config.openai.embeddingModel, input: text.slice(0, 8000) },
      { timeout: 4000, maxRetries: 0 },
    );
    return res.data[0]?.embedding ?? null;
  } catch (err) {
    console.warn("[memory] embedding failed:", (err as Error).message);
    return null;
  }
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function exchangeText(user: string, assistant: string): string {
  return `User: ${user}\nAssistant: ${assistant.slice(0, 3000)}`;
}
