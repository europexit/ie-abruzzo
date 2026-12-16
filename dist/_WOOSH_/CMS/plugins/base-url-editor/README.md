# Base URL Editor (`<base-url-editor>` / `<base-url>`)

Interactive CMS modal for configuring `<base href>` paths, deriving page-specific prefixes against configured site origins, and launching live `?woosh_base_test=` preview tabs to validate relative asset resolution.

## Events

- **Listens**: `woosh:open-base-editor`, `woosh:close-overlays`
- **Fires**: `woosh:content-dirty`, `woosh:flash`

## Exports

- `BaseUrlEditor`, `BaseUrlTag`, `normalizeBaseUrl`, `resolveConfiguredSiteUrl`
