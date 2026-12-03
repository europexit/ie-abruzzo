/**
 * @file vps-server.js
 * @description Standalone portable Node.js VPS server using the exact same `createGitWorkerHandler`
 * for self-hosted backup / migration off Cloudflare Workers.
 *
 * Usage:
 *   PORT=8081 GIT_TOKEN="..." AUTHORIZED_KEYS='{"<keyId>":{...}}' node _WOOSH_/CMS/git-worker/vps-server.js
 * @license AGPL-3.0-only
 */

import http from "node:http";
import { Readable } from "node:stream";
import { createGitWorkerHandler } from "./src/router.js";

const PORT = Number(process.env.PORT || 8081);
const HOST = process.env.HOST || "0.0.0.0";

const handleRequest = createGitWorkerHandler({
  config: {
    authorizedKeys: process.env.AUTHORIZED_KEYS || "{}",
    gitToken: process.env.GIT_TOKEN || "",
    gitUsername: process.env.GIT_USERNAME || "x-access-token",
    allowedOrigins: process.env.ALLOWED_ORIGINS || "",
    defaultRepo: process.env.DEFAULT_GIT_REPO || "",
    defaultBranch: process.env.DEFAULT_GIT_BRANCH || "main",
    allowLocalGit: process.env.ALLOW_LOCAL_GIT || "false",
  },
});

const server = http.createServer(async (req, res) => {
  try {
    const proto = req.headers["x-forwarded-proto"] || "http";
    const host = req.headers.host || `localhost:${PORT}`;
    const fullUrl = `${proto}://${host}${req.url || "/"}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) {
        v.forEach((item) => headers.append(k, item));
      } else if (v !== undefined) {
        headers.set(k, v);
      }
    }

    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      ...(hasBody ? { duplex: "half" } : {}),
    });

    const webRes = await handleRequest(webReq);
    res.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => res.setHeader(key, value));

    if (!webRes.body || req.method === "HEAD") {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(webRes.body);
    const cleanup = () => {
      nodeStream.destroy();
      if (typeof webRes.body?.cancel === "function") {
        webRes.body.cancel().catch(() => {});
      }
    };
    res.once("close", () => {
      if (!res.writableEnded) cleanup();
    });
    nodeStream.once("error", () => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ ok: false, error: "Upstream stream failed." }));
      } else {
        res.destroy();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: err.message }));
    } else {
      res.destroy();
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Woosh Git Worker VPS server listening at http://${HOST}:${PORT}`);
});
