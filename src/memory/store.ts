import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DayKey } from "../util/time.ts";

export interface SourceRef {
  n: number;
  title: string;
  url: string;
  publishedDate?: string;
}

/** One user message + the agent's final answer. The unit of memory. */
export interface Exchange {
  id: string;
  threadId: string;
  /** ISO instant. */
  at: string;
  /** Calendar day in the user's timezone at the time of the exchange. */
  day: DayKey;
  tz: string;
  user: string;
  assistant: string;
  sources: SourceRef[];
  searches: string[];
  embedding?: number[];
}

export interface Thread {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

interface Db {
  version: 1;
  threads: Thread[];
  exchanges: Exchange[];
}

/**
 * A single JSON file, loaded into memory and rewritten atomically on change.
 * A personal assistant accumulates thousands of exchanges, not millions: full scans are sub-millisecond,
 * and it installs anywhere with no native modules. The interface is narrow so SQLite/Postgres can replace it.
 */
export class MemoryStore {
  private db: Db;
  private readonly file: string;
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, "memory.json");
    this.db = fs.existsSync(this.file)
      ? (JSON.parse(fs.readFileSync(this.file, "utf8")) as Db)
      : { version: 1, threads: [], exchanges: [] };
  }

  listThreads(): Thread[] {
    return [...this.db.threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getThread(id: string): Thread | undefined {
    return this.db.threads.find((t) => t.id === id);
  }

  createThread(title: string, at = new Date()): Thread {
    const t: Thread = { id: randomUUID(), title, createdAt: at.toISOString(), updatedAt: at.toISOString() };
    this.db.threads.push(t);
    this.persist();
    return t;
  }

  deleteThread(id: string): void {
    this.db.threads = this.db.threads.filter((t) => t.id !== id);
    this.db.exchanges = this.db.exchanges.filter((e) => e.threadId !== id);
    this.persist();
  }

  threadExchanges(threadId: string): Exchange[] {
    return this.db.exchanges.filter((e) => e.threadId === threadId).sort((a, b) => a.at.localeCompare(b.at));
  }

  allExchanges(): readonly Exchange[] {
    return this.db.exchanges;
  }

  addExchange(e: Omit<Exchange, "id">): Exchange {
    const ex: Exchange = { id: randomUUID(), ...e };
    this.db.exchanges.push(ex);
    const t = this.getThread(e.threadId);
    if (t && t.updatedAt < e.at) t.updatedAt = e.at;
    this.persist();
    return ex;
  }

  setEmbedding(id: string, embedding: number[]): void {
    const ex = this.db.exchanges.find((e) => e.id === id);
    if (!ex) return;
    ex.embedding = embedding;
    this.persist();
  }

  private persist(): void {
    const snapshot = JSON.stringify(this.db);
    this.writing = this.writing
      .then(async () => {
        const tmp = `${this.file}.tmp`;
        await fs.promises.writeFile(tmp, snapshot);
        await fs.promises.rename(tmp, this.file);
      })
      .catch((err) => console.error("[memory] persist failed:", err));
  }

  flush(): Promise<void> {
    return this.writing;
  }
}
