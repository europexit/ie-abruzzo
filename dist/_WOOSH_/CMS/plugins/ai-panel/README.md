# AI Authoring Panel (`<woosh-ai-panel>`)

Optional docked BYO-key AI assistant operating directly on the live page inside WOOSH CMS:
- Supports Gemini and OpenAI-compatible endpoints configured in `CMS/advanced-config.html`.
- Inspects live `<block-editor>` blocks, `<head>` metadata, and Admin `<body>` source with optional pre-apply confirmation and per-operation revert controls.

## Events

- **Listens**: `woosh:open-ai-panel`, `woosh:close-overlays`, `woosh:ai-config-changed`, `woosh:edit-role-change`
- **Fires**: `woosh:ai-panel-open`, `woosh:ai-panel-close`
