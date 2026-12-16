# SRI Integrity Generator (`<woosh-sri-generator>`)

Modular CMS authoring plugin for computing and verifying cryptographic **Subresource Integrity (SRI)** checksums and building copy-ready HTML `<head>` declarations for external or cross-domain modules.

## Purpose

- **Cross-Domain CMS & Engine Hosting**: Load `/_WOOSH_/woosh.js` from another domain (`https://cms.example.com/_WOOSH_/woosh.js`) with `integrity` + `crossorigin="anonymous"`. When Edit Mode runs, optional CMS components (`CMS/cms.js`, plugins, icons, stylesheets) resolve automatically from that same external CMS origin while your static site needs **no special HTTP headers**.
- **Built-in Web Crypto SHA-384 Hashing**: Fetches target modules with CORS and computes SHA-384 (or SHA-256 / SHA-512) digests directly in the browser via `crypto.subtle.digest`.
- **Manual Checksum Input**: Accepts externally generated hashes (`sha256-...`, `sha384-...`, `sha512-...`) with live format and Base64 length validation when a remote host blocks browser CORS inspection.
- **Native Import Map `"integrity"` & Selective Loading**: Outputs `Script Tags Only`, `Import Map Only` (using WHATWG `"imports"` + `"integrity"`), or combined `<head>` snippets—both for the unified `woosh.js` entry point and standalone per-page add-ons.

## Events

| Event | Direction | Detail |
| --- | --- | --- |
| `woosh:open-sri-generator` | Listened | `{ toggle?: boolean, uri?: string, specifier?: string }` |
| `woosh:close-overlays` | Listened | Closes the modal overlay |
