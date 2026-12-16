# 📄 Master Page Architecture & Requirements
**Target Template:** `blank/index.html`

This specification defines the HTML structure, `<head>` metadata contract, and script entry points required for a page to integrate with WOOSH CMS. For high-level system architecture and roles, see [`PROJECT_CONTEXT_SUMMARY.md`](./PROJECT_CONTEXT_SUMMARY.md).

## 1. Dual-Tier Metadata Contract
* **Global Config (Inherited):** Installation-wide settings and `WebSite` / `Organization` JSON-LD are edited in `_WOOSH_/CMS/config.html` and persisted in `/sitemap.html` (`<meta>` tags and `#woosh-global-jsonld`). Do not duplicate global publisher blocks inside individual pages.
* **Page `<head>` (In-File):**
  * **Relationships:** `<link rel="up" href="..." title="..." />` (used by `<peer-page-indexer>` and to auto-populate `BreadcrumbList` JSON-LD in CMS editors; cross-site links use the `title` attribute) and `<link rel="canonical" href="..." />`. Next/previous ordering comes from `/sitemap.html`.
  * **SEO & Social:** `<title>`, `<meta name="description">`, Open Graph (`og:*`), and Twitter Card meta tags.
  * **Page JSON-LD (`#woosh-jsonld-graph`):** `<script type="application/ld+json" id="woosh-jsonld-graph">` using `"@graph"` to describe the page entity (`WebPage`, `Article`, `BlogPosting`) with `headline`, `description`, `image`, `datePublished`, `dateModified`, `author`, `mainEntityOfPage`, and `breadcrumb: { "@id": "...#breadcrumb" }`, paired with the page's `BreadcrumbList` node.
  * **Editing:** Editor Mode provides a safe metadata form with Autofill (`<woosh-meta-plugin>`) and `rel="up"` breadcrumb population; Social Mode exposes inline breadcrumb sync; Admin Mode unlocks full generic `<head>` editing (`<woosh-head-editor>`).

## 2. Required DOM Structure & Components
* **Partials:** `<include-html src="/assets/nav.html">` (or `/_WOOSH_/site/assets/nav.html` in the starter site) inside `<header>` and `<include-html src="/assets/footer.html">` inside `<footer>` (root-relative paths avoid broken links in nested folders).
* **Layout & Discovery Tags:** `<auto-page-title>`, `<jsonld-breadcrumblist>`, `<dynamic-indexer folder="...">`, `<peer-page-indexer target="...">`.
* **Editable Content Zone:** A single `<block-editor id="woosh-editable-content">` per page (plus optional `<form data-woosh-form>` elements managed by `<form-editor>`).
* **Authoring Mounts:** When `woosh.editMode` is `"true"` (or `?woosh_plugins=1` is present), `_WOOSH_/engine/WooshBaseEngine.js` lazy-loads `CMS/cms.js` (resolving from the active engine origin) and mounts `<woosh-ui>`, `<woosh-plugin-manager>`, plus enabled isolated Shadow DOM plugins (`<woosh-meta-plugin>`, `<woosh-source-studio>`, `<woosh-page-actions>`, `<base-url-editor>`, `<sitemap-editor>`, `<woosh-asset-uploader>`, `<woosh-ai-panel>`, `<woosh-cf-publisher>`, `<woosh-git-persister>`, `<woosh-sri-generator>`) communicating strictly via DOM `CustomEvent`s.

## 3. Script Entry Point & Hosting
* **Single Module Include (Local or Cross-Domain with SRI):** `<script type="module" src="/_WOOSH_/woosh.js"></script>` loads enabled plugins via `plugins/register.js` for built-site Web Components and checks Edit Mode safely (deleting `_WOOSH_/CMS/` on production leaves public sites intact). Sites may also host `_WOOSH_/` and `CMS/` on a separate domain using native `<script type="importmap">` (`"integrity"`) plus `<script type="module" src="https://cms.example.com/_WOOSH_/woosh.js" integrity="sha384-..." crossorigin="anonymous"></script>` (and optional standalone per-page add-ons) without custom headers on the consuming static host; optional CMS tools resolve automatically from that external origin.
* **Serving & Precaching:** Copy `_WOOSH_/` into any static host root or run `node _WOOSH_/server.js` (zero build step, zero external npm packages; static files serve CORS headers for cross-origin SRI). Regenerate root-scoped `/woosh-sw.js` from `_WOOSH_/CMS/advanced-config.html` (`_WOOSH_/lib/swGenerator.js`) to support local OPFS/offline preview without custom `Service-Worker-Allowed` headers.

## 4. Save Serialization Flow
Clicking **Persist** (`Ctrl/Cmd+S`) executes: `woosh:before-save` &rarr; `getCleanHTML()` + `woosh:serialized` (preserving source tags when `Orig` is ON in `config.html`, or expanded static HTML when OFF) &rarr; `saveFileSmart()` (staging in browser OPFS by default and optionally writing to SW Cache, Download, or connected FS API directory) &rarr; `generateSitemap()` + `woosh:sitemap-generated` (updating `/sitemap.html`, `sitemap.xml`, and `feed.xml`) &rarr; `woosh:persist-commit` (optional CF/Git workers) &rarr; `woosh:after-save`.

