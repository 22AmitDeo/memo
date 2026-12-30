import type { Request, RequestHandler } from "express";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Memo holds private conversations and has no login, so only this computer may use it: the web chat, its API and the
 * MCP endpoint. The address stops the local network. The Host and Origin headers stop another website open in the
 * user's browser, which could otherwise reach localhost, directly or through DNS rebinding.
 */
export const localOnly: RequestHandler = (req, res, next) => {
  if (isLoopback(req) && isLocalUrl(`http://${req.headers.host}`) && isLocalOrigin(req.headers.origin)) return next();
  res.status(403).json({ error: "Memo only answers this computer" });
};

function isLoopback(req: Request): boolean {
  const address = req.socket.remoteAddress ?? "";
  return address === "::1" || address.replace(/^::ffff:/, "").startsWith("127.");
}

/** Programs send no Origin. Browsers send one with a request that another site could forge. */
function isLocalOrigin(origin: string | undefined): boolean {
  return origin === undefined || isLocalUrl(origin);
}

function isLocalUrl(url: string): boolean {
  return URL.canParse(url) && LOCAL_HOSTS.has(new URL(url).hostname);
}
