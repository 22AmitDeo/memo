# Memo

A chat agent that searches the web, cites its sources and remembers past conversations by date and topic. Its memory is also an MCP server, so other AI tools can search it and add to it.

![Memo's start screen, with example questions and a message box](docs/start.png)

## Run it

You need Node.js 20 or later, a key for an OpenAI-compatible API and a [Tavily](https://app.tavily.com) key.

```bash
npm install
cp .env.example .env   # add your keys
npm run dev            # http://localhost:3000
```

`npm run seed` adds a few days of past conversations to try the memory on. `npm test` runs offline and needs no keys.

## Use the memory from another AI tool

While Memo runs, its MCP endpoint is `http://localhost:3000/mcp` (Streamable HTTP). The endpoint needs no API keys of its own. To add it to Claude Code:

```bash
claude mcp add --transport http memo http://localhost:3000/mcp
```

Then ask something like "What did I ask Memo about Postgres last Tuesday?"

| Tool | What it does |
|---|---|
| `search_memory` | Finds past conversations by date, topic or both, and says when a date has none |
| `get_conversation` | Returns one whole conversation with its sources |
| `save_memory` | Stores a question and its answer |

No tool deletes anything.

This is a real reply from `search_memory`, asked "What did I decide about the billing database today?" after one decision was saved (shortened):

```json
{
  "matches": [
    {
      "day": "2026-12-31",
      "question": "Which database are we using for the billing service?",
      "answer": "Postgres, because invoices need transactions.",
      "why": ["date: \"today\""]
    }
  ],
  "noConversationOn": []
}
```

Ask about a day with nothing stored, and that date comes back in `noConversationOn`, so the AI tool can say so instead of guessing.

## Privacy

Memo has no login, so the chat, its API and the MCP endpoint only answer this computer. They refuse other devices on your network and other websites open in your browser.

## How it works

[DESIGN.md](DESIGN.md) explains the memory, the agent loop, the MCP server and the options I rejected.

| Part | Where |
|---|---|
| Agent loop: streaming, parallel tool calls, citations | [src/agent/agent.ts](src/agent/agent.ts) |
| Recall: dates, BM25 and embeddings | [src/memory/recall.ts](src/memory/recall.ts), [src/memory/temporal.ts](src/memory/temporal.ts) |
| MCP tools and endpoint | [src/mcp/tools.ts](src/mcp/tools.ts), [src/mcp/http.ts](src/mcp/http.ts) |
| Tests | [test](test) |

## Licence

[MIT](LICENSE)
