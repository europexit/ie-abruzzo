# 🌐 Project Context Summary: WOOSH CMS (V2 - Metadata Driven)

WOOSH CMS is a database-free, zero-build Web Components CMS for static HTML websites. Its core principle is **Metadata Ownership**: each HTML page carries its own content and page-level `<head>` metadata, while site-wide configuration lives in one consolidated source of truth. See [`MASTER_PAGE_ARCHITECTURE.md`](./MASTER_PAGE_ARCHITECTURE.md) for the `blank/index.html` template contract.

## 📂 Directory Structure Overview
The project serves static files from `www/` and is split cleanly between content and runtime:

1. **Served Site Root (`www/index.html`, `www/woosh-sw.js`)**: Public home page and root-scoped Service Worker (`_WOOSH_/site/assets/` holds the starter site's shared CSS, fonts, and HTML partials `nav.html`, `footer.html`, `sidebar.html` loaded via `<include-html>`).
2. **`www/_WOOSH_/` (System Folder)**:
   - `woosh.js`, `engine/`, `lib/`: Always-on runtime loader, zero-UI base engine (`WooshBaseEngine.js`, `pluginManager.js`), and persistence/sitemap/i18n utilities.
   - `plugins/vanilla/<slug>/`: Self-contained, framework-free vanilla Web Components with zero engine/lib imports (each packaged with component `.js`, `index.js`, `plugin.json`, `README.md`, and `*.test.js`).
   - `plugins/woosh/<slug>/`: Self-contained WOOSH-aware runtime plugins & adapters bound to `engine/WooshBaseEngine.js`.
   - Root `sitemap.html`: Consolidated HTML navigation map, global `<meta>` config tags, and `#woosh-global-jsonld`.
   - `site/`: Built-in documentation site and `blank/index.html` starter template.
   - `CMS/`: Optional authoring subsystem (`CMS/engine/` toolbar + `<woosh-plugin-manager>`, `CMS/plugins/<slug>/` self-contained editors including `<woosh-sri-generator>`, `config.html`, `advanced-config.html`, `fs-publish.html`, and disabled-by-default Cloudflare/Git workers). Safe to delete on read-only production deployments.

## 🧱 Data Ownership & Authoring Roles
* **Page Level**: Content blocks (`<block-editor id="woosh-editable-content">`), marked forms (`form[data-woosh-form]`), SEO/social meta tags, `rel="up"`, and `#woosh-jsonld-graph` (`WebPage`/`Article` + `BreadcrumbList`, rendered by `<jsonld-breadcrumblist>`) stay inside each page's HTML file. Page ordering is inferred directly from `/sitemap.html`.
* **Global Level**: Optional Base URL & Domain overrides (`_WOOSH_/CMS/advanced-config.html`), sitemap path, and site-wide `WebSite` / `Organization` JSON-LD are edited via `_WOOSH_/CMS/config.html` and stored in `/sitemap.html`, preventing duplicate publisher declarations across pages.
* **Authoring Roles (`config.html`)**:
  * **Social Mode**: Streamlined single-`<pre>` post composer with inline breadcrumb metadata, hero image, and bottom attachments.
  * **Editor Mode (default)**: Authoring inside `<block-editor>`, form editing, and safe page metadata form fields with Autofill.
  * **Admin Mode**: Unlocks the full `<head>` Editor (`<woosh-head-editor>`), bulk static export in `config.html`, and unified Source Studio (`<woosh-source-studio>`) for raw `<body>`, CSS, `<include-html>` fragments, and site text files.

## ⚙️ Authoring Workflow
1. **Configure**: Fresh installs default to browser OPFS staging (`useOpfs: true`) with all publishing targets disabled. Administrators customize authoring role (`Social`, `Editor`, `Admin`), CMS language, `Orig` mode, and site metadata in `_WOOSH_/CMS/config.html`; persistence options, Domain/Base URL, `/woosh-sw.js` caching, and AI keys in `_WOOSH_/CMS/advanced-config.html`; local folder publishing in `_WOOSH_/CMS/fs-publish.html`; worker targets in `cf-worker.html` / `git-worker.html`; and plugin toggles in `<woosh-plugin-manager>`.
2. **Initialize (Self-Hosted or Cross-Domain with SRI)**: Pages load the single entry point (`/_WOOSH_/woosh.js` locally, or from another CMS domain via `<script type="importmap">` `"integrity"` + `<script type="module" integrity crossorigin="anonymous">` generated with `<woosh-sri-generator>`), registering enabled `vanilla` + `woosh` plugins and lazy-loading `CMS/cms.js` from the engine's own origin when Edit Mode is active.
3. **Edit & Import**: Authors edit blocks, Markdown, or LibreOffice/Word imports (`cleanLibreOfficeHTML()`) in `<block-editor>`, update page metadata or raw `<head>`/`<body>`/CSS/partials (in Admin Mode), and organize order via `<sitemap-editor>`.
4. **Persist & Regenerate**: Saving captures clean HTML (preserving source tags when `Orig` is ON in `config.html`, or expanded static HTML when OFF), stages locally in OPFS (plus optional FS API, SW Cache, Download, or Worker targets), regenerates `/sitemap.html`, `sitemap.xml`, and Atom `feed.xml`, and emits `woosh:persist-commit`.
