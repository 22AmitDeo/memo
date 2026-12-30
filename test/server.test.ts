import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The real server in its own process, so these tests cover how it is put together.
const port = await freePort();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "memo-server-"));
const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
  env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, EMBEDDING_MODEL: "none" },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise<void>((resolve, reject) => {
  server.stdout.on("data", (chunk) => String(chunk).includes("Memo running") && resolve());
  server.once("exit", (code) => reject(new Error(`The server stopped with code ${code}`)));
});

after(async () => {
  const exited = new Promise((resolve) => server.once("exit", resolve));
  server.kill();
  await exited;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const ROUTES: [string, string][] = [["GET", "/"], ["GET", "/api/threads"], ["POST", "/mcp"]];

test("this computer reaches the chat, its API and the MCP endpoint", async () => {
  for (const [method, route] of ROUTES) {
    assert.equal(await status(method, route), 200, route);
    assert.equal(await status(method, route, { Origin: `http://localhost:${port}` }), 200, route);
  }
});

test("another website reaches none of them", async () => {
  for (const [method, route] of ROUTES) {
    assert.equal(await status(method, route, { Origin: "https://evil.example" }), 403, route);
    assert.equal(await status(method, route, { Origin: "null" }), 403, route);
    assert.equal(await status(method, route, { Host: `evil.example:${port}` }), 403, route);
    assert.equal(await status(method, route, { Host: "localhost.evil.example" }), 403, route);
  }
});

const lan = Object.values(os.networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
test("the local network does not reach it", { skip: !lan && "this computer has no network address" }, async () => {
  await assert.rejects(status("GET", "/api/threads", { Host: "localhost" }, lan), { code: "ECONNREFUSED" });
});

/** A raw request, since fetch does not let a caller set Host. */
function status(method: string, route: string, headers: Record<string, string> = {}, host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host, port, path: route, method,
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      },
    );
    req.on("error", reject);
    req.end(method === "POST" ? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) : undefined);
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });
}
