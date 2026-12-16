# Include HTML (`<include-html>`)

WOOSH-aware Web Component that fetches external HTML partials, rewrites configured system-root paths dynamically, live-updates when Source Studio edits fragments, and blocks serialization until pending includes settle.

## Attributes

- `src`: Partial HTML path or URL (required).
- `shadow`: `"open" | "closed" | "none"` (when omitted outside edit mode, replaces host tag).
- `filter-tag`: Optional tag name to extract inner content from.
- `filter-regexp`: Optional case-insensitive RegExp with capture group 1.

## Events

- **Listens**: `woosh:fragment-updated`, `woosh:before-save`, `woosh:before-publish`, `woosh:before-download`
- **Fires**: `load`, `error`

## Usage

```html
<include-html src="/partials/nav.html" shadow="none"></include-html>
```
