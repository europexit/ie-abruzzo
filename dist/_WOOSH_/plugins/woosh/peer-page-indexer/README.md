# Peer Page Indexer (`<peer-page-indexer>`)

Indexes sibling section pages across parallel directories that share the same `<link rel="up">` parent destination in `sitemap.xml`, refreshing when the sitemap or publish events emit.

## Attributes

- `target`: Reference page path (defaults to current pathname).
- `format`: `"grid"` (default) or `"list"`.
- `exclude-current`: `"true" | "false"` (default `"false"`).
- `reverse`: Reverse sitemap order.

## Events

- **Listens**: `woosh:sitemap-generated`, `woosh:after-publish`

## Usage

```html
<peer-page-indexer format="grid" exclude-current="true"></peer-page-indexer>
```
