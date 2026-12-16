# Head Editor (`<woosh-head-editor>`)

Admin-mode structured `<head>` block editor Web Component embedded inside `<woosh-meta-plugin>`. Inspects, adds, reorders, duplicates, and serializes `<meta>`, `<link>`, `<title>`, `<style>`, `<script>`, and JSON-LD `@graph` blocks, with cross-site autofill scanning.

## Capabilities

- Block inspector and raw `<head>` HTML view switcher with session undo/redo.
- Inline JSON-LD editor with validation and `rel="up"` breadcrumb synchronization.
- Site-wide semantic Autofill candidate discovery via `siteScanner`.

## Events & Integration

- Hosted by `<woosh-meta-plugin>` during Admin Mode (`woosh:open-meta-editor`).
- Registers itself with the Base Engine (`id: "cms-head-editor"`).
