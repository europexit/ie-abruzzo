/**
 * @file vps-server.js
 * @description Standalone Node.js VPS server using the exact same `createPublisherHandler`
 * and `createFsAdapter` for seamless migration off Cloudflare Workers Free tier.
 *
 * Usage:
 *   PORT=8080 DATA_DIR=./vps-data AUTHORIZED_KEYS='{"<keyId>":{...}}' node cf-worker/vps-server.js
 * @license AGPL-3.0-only
 */

import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { createFsAdapter } from "./src/adapters/fsAdapter.js";
import { createPublisherHandler } from "./src/router.js";

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";
const DATA_DIR = path.resolve(process.env.DATA_DIR || "./woosh-vps-data");

const storage = createFsAdapter(DATA_DIR);
const handleRequest = createPublisherHandler({
  storage,
  config: {
    authorizedKeys: process.env.AUTHORIZED_KEYS || "{}",
    sizeThresholdBytes: process.env.ASSET_SIZE_THRESHOLD_BYTES,
    backupRetentionDays: process.env.BACKUP_RETENTION_DAYS,
    siteOrigin: process.env.SITE_ORIGIN || "",
    allowedOrigins: process.env.ALLOWED_ORIGINS || "",
    allowPublicExport: process.env.ALLOW_PUBLIC_EXPORT || "false",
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
  console.log(`Woosh VPS publisher listening at http://${HOST}:${PORT} (data: ${DATA_DIR})`);
});
