# Facebook Auto-Post (`<fb-autopost>`)

Zero-dependency Vanilla Web Component for importing a user-supplied Facebook Page Access Token into `sessionStorage` (default, cleared on tab close) or `localStorage` (persistent across restarts) and publishing comments to Facebook Page posts via Graph API `v25.0`.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/fb-autopost/FbAutoPost.js"></script>
<fb-autopost
  storage="session"
  storage-key="woosh.fbPageToken"
  post-id="1234567890_9876543210"
></fb-autopost>
```

## Token Import Formats

- Raw Facebook Page Access Token (`EAA...`) or `Bearer EAA...`
- JSON snippet or uploaded `.json` file (`{ "access_token": "...", "storage": "session" | "local" }`)
- Key/value line (`FB_PAGE_TOKEN=...` or `ACCESS_TOKEN=...`)

## Attributes

- `storage`: `"session"` (default) or `"local"`
- `storage-key`: Storage key name (default `"woosh.fbPageToken"`)
- `post-id`: Optional default Facebook Post ID or `facebook.com` post URL
- `message`: Optional pre-filled comment message
- `graph-version`: Graph API version (default `"v25.0"`)
- `heading`: Panel heading text
- `compact`: Compact padding layout

## Methods & Exports

- **Element methods**: `getToken()`, `getStorageMode()`, `setStorageMode(mode)`, `importToken(tokenOrJson, mode?)`, `clearToken()`, `postComment(postId?, message?)`
- **Module exports**: `postFacebookComment`, `publishFacebookComment`, `saveFacebookToken`, `getStoredFacebookToken`, `inspectFacebookTokenState`, `switchFacebookTokenStorage`, `clearFacebookToken`, `importFacebookTokenPayload`, `normalizeFacebookPostId`, `maskFacebookToken`

## Events

- `fb-token-change`: `{ detail: { hasToken, storageMode, maskedToken, storageKey } }`
- `fb-post-success`: `{ detail: { id, postId, message, storageMode, data } }`
- `fb-post-error`: `{ detail: { error, postId, storageMode } }`
