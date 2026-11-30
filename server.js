/**
 * @file server.js
 * @description Thin root preview entrypoint delegating to the zero-dependency
 * `_WOOSH_/server.js` server so target installations only need `_WOOSH_`.
 * @license AGPL-3.0-only
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { startWooshServer } from "./www/_WOOSH_/server.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

startWooshServer({ rootDir: path.join(__dirname, "www") }).catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
