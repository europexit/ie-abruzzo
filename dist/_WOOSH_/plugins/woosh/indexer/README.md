# Directory Indexer (`<dynamic-indexer>`)

Generates an ordered list of pages inside a folder based on `sitemap.xml` and refreshes automatically when the sitemap regenerates or after publish.

## Attributes

- `folder`: Directory path to list (defaults to current page directory).
- `start`: Optional first URI to include.
- `reverse`: Reverse sitemap order.
- `exclude-current`: `"true" | "false"` (default `"true"`).
- `exclude-index`: `"true" | "false"` (default `"true"` when siblings exist).

## Events

- **Listens**: `woosh:sitemap-generated`, `woosh:after-publish`

## Usage

```html
<dynamic-indexer folder="/docs/" exclude-current="true"></dynamic-indexer>
```
