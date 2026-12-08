/**
 * @file index.js
 * @description Cloudflare Worker entrypoint for Woosh Git Repository Persistence.
 * Verifies incoming requests using the admin's AUTHORIZED_KEYS ECDSA P-256 public keys
 * and commits atomic file batches to GitHub, GitLab, Codeberg/Forgejo, or Plain Git
 * using GIT_TOKEN kept strictly in Worker secrets.
 * @license AGPL-3.0-only
 */

import { createGitWorkerHandler } from "./router.js";

const handler = createGitWorkerHandler();

export default {
  async fetch(request, env) {
    return handler(request, env);
  },
};
