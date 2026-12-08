# 🌐 Project Context Summary: WOOSH CMS (V2 - Metadata Driven)

WOOSH CMS is a database-free, zero-build Web Components CMS for static HTML websites. Its core principle is **Metadata Ownership**: each HTML page carries its own content and page-level `<head>` metadata, while site-wide configuration lives in one consolidated source of truth. See [`MASTER_PAGE_ARCHITECTURE.md`](./MASTER_PAGE_ARCHITECTURE.md) for the `blank/index.html` template contract.

## 📂 Directory Structure Overview
The project serves static files from `www/` and is split cleanly between content and runtime:

1. **Served Site Root (`www/index.html`, `www/woosh-sw.js`)**: Public home page and root-scoped Service Worker (`_WOOSH_/site/assets/` holds the starter site's shared CSS, fonts, and HTML partials `nav.html`, `footer.html`, `sidebar.html` loaded via `<include-html>`).
2. **`www/_WOOSH_/` (System Folder)**:
   - `woosh.js`, `lib/`, `plugins/site/`, `plugins/woosh/`: Always-on runtime loader and built-site Web Components.
   - `sitemap.html`: Consolidated HTML navigation map and global config JSON (`#woosh-site-config`, `#woosh-global-jsonld`).
   - `site/`: Built-in documentation site and `blank/index.html` starter template.
   - `CMS/`: Optional authoring subsystem (engine, role-gated editors, Source Studio, `config.html`, and Cloudflare/Git workers). Safe to delete on read-only production deployments.

## 🧱 Data Ownership & Authoring Roles
* **Page Level**: Content blocks (`<block-editor id="woosh-editable-content">`), marked forms (`form[data-woosh-form]`), SEO/social meta tags, `rel="up"`, and `#woosh-jsonld-graph` (`WebPage`/`Article` + `BreadcrumbList`, rendered by `<jsonld-breadcrumblist>`) stay inside each page's HTML file. Page ordering is inferred directly from `_WOOSH_/sitemap.html`.
* **Global Level**: Base URL, domain, sitemap/feed paths, and site-wide `WebSite` / `Organization` JSON-LD are edited via `_WOOSH_/CMS/config.html` and stored in `_WOOSH_/sitemap.html`, preventing duplicate publisher declarations across pages.
* **Authoring Roles (`config.html`)**:
  * **Editor Mode (default)**: Authoring inside `<block-editor>`, form editing, and safe page metadata form fields with Autofill.
  * **Admin Mode**: Unlocks the full `<head>` Editor (`<woosh-head-editor>`) and unified Source Studio (`<woosh-source-studio>`) for raw `<body>`, CSS, `<include-html>` fragments, and site text files.

## ⚙️ Authoring Workflow
1. **Configure**: Administrators set site defaults, persistence targets (File System Access API, OPFS/SW Cache, downloads, remote Workers), and authoring role (`Editor` vs `Admin`) in `_WOOSH_/CMS/config.html`.
2. **Initialize**: Pages load `/_WOOSH_/woosh.js`, registering built-site plugins and lazy-loading `_WOOSH_/CMS/cms.js` only when Edit Mode is active.
3. **Edit & Import**: Authors edit blocks or LibreOffice/Word imports (`cleanLibreOfficeHTML()`) in `<block-editor>`, update page metadata or raw `<head>`/`<body>`/CSS/partials (in Admin Mode), and organize order via `<sitemap-editor>`.
4. **Persist & Regenerate**: Saving captures clean HTML (preserving source tags when `Orig` is checked, or expanded static HTML when unchecked), persists locally or via Workers, and automatically regenerates `_WOOSH_/sitemap.html`, `sitemap.xml`, and Atom `feed.xml`.
