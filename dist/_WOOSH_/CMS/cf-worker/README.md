# Woosh Cloudflare Worker Publisher (Static Assets + KV + VPS Portable)

## Architecture & Free Tier Optimization
- **Unlimited Free Static Assets**: The Worker config (`wrangler.toml.txt` / `cloudflare.config.ts`) sets `run_worker_first = false` so normal static assets placed in `./public` (or pushed via Cloudflare Workers Assets Direct Upload API) are served directly at the edge with **0 Worker requests** and **0 ms Worker CPU**.
- **KV Storage for Big Assets & Staged Updates**: Assets larger than `ASSET_SIZE_THRESHOLD_BYTES` (default `1 MiB`) go to `WOOSH_KV` (automatically chunked at `20 MiB` to exceed KV's `25 MiB` single-value cap) and stream back with `ETag`, `Cache-Control`, and zero SSI/template processing.
- **Stateless Asymmetric Auth**: Every publish, delete, version restore, and export request is signed in the browser using an ECDSA P-256 private key (`crypto.subtle`) and verified statelessly on the Worker against `AUTHORIZED_KEYS` (`X-Woosh-Key-Id`, `X-Woosh-Timestamp`, `X-Woosh-Content-Sha256`, `X-Woosh-Signature`) with isolate-level key caching (`< 1 ms` CPU, `0` KV reads on auth failure).
- **Naive Versioning**: Overwriting or deleting a path copies the previous version into `verdata:`/`vermeta:` with `expirationTtl = BACKUP_RETENTION_DAYS * 86400`, so Cloudflare KV automatically deletes expired backups with zero Worker CPU.
- **Plain URL Export (`wget -i`)**: `GET /_woosh_export` returns one absolute HTTPS URL per line (`text/plain`), synced from a single `__woosh_index__` key (`O(1)` KV read).

## Cloudflare Setup
1. Copy `_WOOSH_/CMS/cf-worker/` into an external deploy directory and rename `wrangler.toml.txt` to `wrangler.toml`.
2. Create a KV namespace: `npx cf kv namespace create WOOSH_KV`, set its `id` in `wrangler.toml`, then generate `cloudflare.config.ts`:
   ```bash
   npx cf migrate
   ```
3. Open Woosh **CF Worker Configuration** (`/_WOOSH_/CMS/cf-worker.html`) -> click **Generate Keypair** -> copy the `AUTHORIZED_KEYS` JSON.
4. Upload the secret:
   ```bash
   npx cf workers secrets update AUTHORIZED_KEYS --worker woosh-publisher
   ```
5. *(Optional, for automatic runtime promotion of `<= 1 MiB` uploads into Cloudflare's static `[assets]` tier)*: set `CF_API_TOKEN`, `CF_ACCOUNT_ID`, and `CF_SCRIPT_NAME` secrets, or sync periodically using `wget -i`:
   ```bash
   # Download all published files into ./public and deploy static tier
   wget -i woosh-urls.txt -x -nH -P ./public
   npx cf deploy
   ```
6. Custom domain with HTTPS: add your Cloudflare-managed zone domain under `routes` before migrating (or configure routes in `cloudflare.config.ts`), then run `npx cf deploy`.

## Porting to a VPS
All routing, crypto verification, versioning, and `wget -i` export logic live in `src/core.js` and `src/router.js`. To scale beyond Cloudflare Free tier limits onto any Linux VPS:
```bash
PORT=8080 DATA_DIR=/var/www/woosh-data AUTHORIZED_KEYS='{"<keyId>":{...}}' node _WOOSH_/CMS/cf-worker/vps-server.js
```
Place Nginx or Caddy in front of `/var/www/woosh-data/public` for native disk static serving and proxy `/_woosh_*` + `/kv` misses to port `8080`.
