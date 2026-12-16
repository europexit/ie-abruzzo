# PageMesh Search (`<page-mesh-search>`)

Decentralized full-text site search backed by IndexedDB and sharded `_pm.json` per-page index files, with automatic post-save and post-delete synchronization in edit mode.

## Attributes

- `sitemap`: Custom sitemap path override.
- `index-class`: CSS class used to scope indexable elements (default `"search-indexable"`).
- `min-chars`: Minimum query length (default `2`).
- `debounce`: Typing debounce delay in ms (default `120`).
- `reindex-interval`: Cache refresh interval (default `"15m"`).
- `placeholder`: Input placeholder text.
- `results-limit`: Maximum search results (default `8`).

## Events

- **Listens**: `woosh:edit-mode-change`, `woosh:sitemap-generated`, `woosh:after-save`, `woosh:after-publish`, `woosh:after-delete`
- **Fires**: `pms:synced`, `pms:select`, `pms:index-generated`, `pms:index-deleted`

## Usage

```html
<page-mesh-search placeholder="Search documentation..."></page-mesh-search>
```
