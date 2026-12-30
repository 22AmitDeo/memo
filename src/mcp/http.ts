import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router } from "express";
import type { MemoryStore } from "../memory/store.ts";
import { createMcpServer } from "./tools.ts";

/**
 * The MCP endpoint, over Streamable HTTP inside Memo's own server. The store lives in this process's memory, so a
 * second process, such as a stdio server, would overwrite what the chat saves.
 *
 * Stateless: no tool needs a session, so each request gets its own server and transport and none is kept.
 * It has no login: server.ts puts localOnly in front of it.
 */
export function mcpRouter(store: MemoryStore): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    const server = createMcpServer(store);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[mcp] request failed:", err);
      if (!res.headersSent) res.status(500).json(rpcError(-32603, "Internal server error"));
    }
  });

  // GET opens a stream for server messages and DELETE ends a session. A stateless server has neither.
  router.all("/", (_req, res) => {
    res.set("Allow", "POST").status(405).json(rpcError(-32000, "Method not allowed"));
  });

  return router;
}

function rpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}
