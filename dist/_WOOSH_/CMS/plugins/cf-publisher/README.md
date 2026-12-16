# Cloudflare Publisher (`<woosh-cf-publisher>`)

Pre-publish checklist orchestrator and optional Cloudflare Worker publish adapter:
- Presents pending staged OPFS edits with inline diffs, selective publish checkboxes, draft promotion, and discard actions.
- Queries pluggable batch publish targets (`woosh:query-publish-targets`) and dispatches batch commits to FS API, Cloudflare Worker (disabled unless configured), or Git Repo adapters.

## Events

- **Listens**: `woosh:open-publish`, `woosh:persist-commit`, `woosh:close-overlays`
- **Fires**: `woosh:query-publish-targets`, `woosh:publish-batch-target`, `woosh:promote-draft`, `woosh:content-clean`, `woosh:pending-updated`, `woosh:flash`
