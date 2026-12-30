import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router, type Request, type RequestHandler } from "express";
import type { MemoryStore } from "../memory/store.ts";
import { createMcpServer } from "./tools.ts";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The MCP endpoint, over Streamable HTTP inside Memo's own server. The store lives in this process's memory, so a
 * second process, such as a stdio server, would overwrite what the chat saves.
 *
 * Stateless: no tool needs a session, so each request gets its own server and transport and none is kept.
 */
export function mcpRouter(store: MemoryStore): Router {
  const router = Router();
  router.use(localOnly);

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

/**
 * The memory is private and the endpoint has no login, so only programs on this computer may call it. The address
 * stops the local network. The Host and Origin headers stop a website open in the user's browser, which could
 * otherwise reach localhost, directly or through DNS rebinding.
 */
const localOnly: RequestHandler = (req, res, next) => {
  if (isLoopback(req) && isLocalUrl(`http://${req.headers.host}`) && isLocalOrigin(req.headers.origin)) return next();
  res.status(403).json(rpcError(-32000, "Memo's MCP endpoint only answers programs on this computer"));
};

function isLoopback(req: Request): boolean {
  const address = req.socket.remoteAddress ?? "";
  return address === "::1" || address.replace(/^::ffff:/, "").startsWith("127.");
}

/** Programs send no Origin. Browsers do. */
function isLocalOrigin(origin: string | undefined): boolean {
  return origin === undefined || isLocalUrl(origin);
}

function isLocalUrl(url: string): boolean {
  return URL.canParse(url) && LOCAL_HOSTS.has(new URL(url).hostname);
}

function rpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}
