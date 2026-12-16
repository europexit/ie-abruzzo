# WOOSH CMS Git Persistence Worker (CF Worker + Portable Node VPS)

Separate stateless Git publisher supporting **GitHub**, **GitLab**, **Codeberg / Forgejo / Gitea**, and **Plain Git Smart HTTP** with single atomic multi-file commits.

## Authentication Model

1. **Client Request Auth (`AUTHORIZED_KEYS`)**: Signed in the browser with the shared Woosh ECDSA P-256 publisher keypair (`X-Woosh-Key-Id`, `X-Woosh-Timestamp`, `X-Woosh-Content-Sha256`, `X-Woosh-Signature`). Admins independently paste the desired `AUTHORIZED_KEYS` JSON map into this Worker and/or the Static Assets Worker.
2. **Upstream Git Auth (`GIT_TOKEN`)**: Stored strictly as a Cloudflare Worker secret or VPS environment variable (`GIT_TOKEN`). Never sent to or persisted in the browser.

## Deploy on Cloudflare Workers

Copy `_WOOSH_/CMS/git-worker/` into an external deploy directory, rename `wrangler.toml.txt` to `wrangler.toml`, set `ALLOWED_ORIGINS` to your WOOSH origin(s) (e.g. `https://example.com`), then migrate and deploy with `cf`:

```bash
npx cf migrate
npx cf workers secrets update AUTHORIZED_KEYS --worker woosh-git-worker
npx cf workers secrets update GIT_TOKEN --worker woosh-git-worker
npx cf deploy
```

## Run as Portable Self-Hosted Node.js VPS Backup

```bash
PORT=8081 \
GIT_TOKEN="your_repo_token" \
AUTHORIZED_KEYS='{"<keyId>": { ...jwk... }}' \
ALLOWED_ORIGINS="https://example.com" \
node _WOOSH_/CMS/git-worker/vps-server.js
```

## Endpoints

- `GET /_woosh_git_health` — Lightweight status check (providers, key IDs, token presence boolean).
- `POST /_woosh_git_test` — Signed repository & branch connectivity test.
- `POST /_woosh_git_commit` — Signed single atomic multi-file commit (`files[]`, `message`, `branch`, `basePath`).
