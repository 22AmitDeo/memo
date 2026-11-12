/**
 * Builds realistic, backdated history by running real questions through the agent with a past `now`.
 * The answers are genuine (live search, real sources), only their dates are shifted, so questions like
 * "Last Tuesday I asked you about Postgres hosting. Has pricing changed?" can be tried immediately.
 *
 *   npm run seed
 */
import { runTurn } from "../src/agent/agent.ts";
import { config, missingKeys } from "../src/config.ts";
import { MemoryStore } from "../src/memory/store.ts";
import { dayLabel, localDayKey, wallClock } from "../src/util/time.ts";

const missing = missingKeys();
if (missing.length) {
  console.error(`Missing ${missing.join(", ")}. Copy .env.example to .env first.`);
  process.exit(1);
}

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const today = wallClock(new Date(), tz);

/** Most recent past occurrence of a weekday (0 = Sunday), never today. */
function lastWeekday(weekday: number): Date {
  const back = (today.getDay() - weekday + 7) % 7 || 7;
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - back, 11, 0);
}
function daysAgo(n: number): Date {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - n, 16, 30);
}

const seeds: { when: Date; turns: string[] }[] = [
  {
    when: daysAgo(10),
    turns: ["What's the latest Node.js LTS release and what are the headline changes?"],
  },
  {
    when: lastWeekday(1),
    turns: [
      "We're a 20-person sales team. Shortlist 5 CRM tools that fit us, with current per-seat pricing.",
      "Which of those has the best built-in email sequencing?",
    ],
  },
  {
    when: lastWeekday(2),
    turns: ["Compare managed Postgres hosting for a small SaaS: Neon, Supabase, AWS RDS and Render. What does the entry paid tier cost?"],
  },
];

const store = new MemoryStore(config.dataDir);
for (const seed of seeds) {
  // `when` holds wall-clock fields in `tz`; convert to the real instant via the current offset.
  const offsetMs = wallClock(new Date(), tz).getTime() - Date.now();
  let at = new Date(seed.when.getTime() - offsetMs);
  const thread = store.createThread(seed.turns[0]!.slice(0, 57) + "…", at);
  console.log(`\n${dayLabel(localDayKey(seed.when))}`);
  for (const message of seed.turns) {
    process.stdout.write(`  > ${message}\n    `);
    await runTurn(store, {
      threadId: thread.id,
      message,
      tz,
      now: at,
      emit: (e) => e.type === "search" && process.stdout.write("·"),
    });
    process.stdout.write(" done\n");
    at = new Date(at.getTime() + 3 * 60_000);
  }
}
await new Promise((r) => setTimeout(r, 3000)); // let background embeddings land
await store.flush();

console.log(`
Seeded. Start the app (npm run dev) and try, in a new chat:
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?"
  "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?"
  "What did I ask you on ${dayLabel(localDayKey(daysAgo(10))).replace(/^\w+ /, "")}? Is your answer still correct today?"`);
