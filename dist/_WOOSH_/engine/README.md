# WOOSH Core Engine & Toolbar

The WOOSH Core Engine consists of two distinct layers:

1. **Runtime Base Engine (`engine/WooshBaseEngine.js`)** — Loaded on every page via `/_WOOSH_/woosh.js`. Provides the standardized `WOOSH_EVENTS` CustomEvent bus, Orig serialization flag management, Edit Mode and Role detection (`social`, `editor`, `admin`), structural `<block-editor>` fallback styles, and graceful conditional booting of `/_WOOSH_/CMS/cms.js`.
2. **Authoring Toolbar (`CMS/engine/WooshEngine.js`, `<woosh-ui>`)** — Loaded only in Edit Mode. Renders the draggable floating authoring toolbar, role-gated tool triggers, Save/Persist/Publish workflows, Staged OPFS diff popover, Plugin Manager trigger, SRI generator trigger, and Site Configuration link (where Role and `Orig` preferences are configured).

## Default Persistence & Publishing Configuration

- **Local Staging**: Origin Private File System (`OPFS`) is enabled by default (`useOpfs: true`).
- **Publishing Targets**: All external/filesystem targets (`useFsApi`, `useSwCache`, `useDownload`, Cloudflare Worker, Git Worker) default to disabled until explicitly configured by the site owner.
