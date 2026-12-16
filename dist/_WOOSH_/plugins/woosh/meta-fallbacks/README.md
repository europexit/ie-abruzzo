# Meta Fallbacks (`<meta-fallbacks>`)

Populates blank Open Graph, Twitter Card, `<link rel="canonical">`, and JSON-LD structured data nodes using the page's live `<title>`, description, primary image, and URL.

## Exports

- `applyMetaFallbacks()`: Synchronously populates blank metadata nodes in `<head>`.
- `fillJsonLdFallbackFields(ld, ctx)`: Pure helper updating JSON-LD `@graph` or standalone objects.

## Usage

```html
<meta-fallbacks></meta-fallbacks>
```
