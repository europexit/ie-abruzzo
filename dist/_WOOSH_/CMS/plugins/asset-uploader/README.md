# Asset Uploader (`<woosh-asset-uploader>`)

Decoupled binary/media upload modal for WOOSH CMS:
- Stages uploaded assets in OPFS for instant local preview by default, and optionally writes directly to connected FS API, Git Worker, or Cloudflare Worker targets.
- Validates destination folders (`/assets/<year>/` from toolbar or current folder from `<block-editor>`), warns on large images or Cloudflare KV size limits, and returns copyable relative URIs.

## Events

- **Listens**: `woosh:open-asset-uploader`, `woosh:close-overlays`, `woosh:keypair-state-changed`
- **Fires**: `woosh:asset-uploaded`, `woosh:flash`
