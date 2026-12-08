# 📄 Master Page Architecture & Requirements
**Target Template:** `blank/index.html`

This specification defines the HTML structure, `<head>` metadata contract, and script entry points required for a page to integrate with WOOSH CMS. For high-level system architecture and roles, see [`PROJECT_CONTEXT_SUMMARY.md`](./PROJECT_CONTEXT_SUMMARY.md).

## 1. Dual-Tier Metadata Contract
* **Global Config (Inherited):** Installation-wide settings and `WebSite` / `Organization` JSON-LD are edited in `_WOOSH_/CMS/config.html` and persisted in `_WOOSH_/sitemap.html` (`#woosh-site-config`, `#woosh-global-jsonld`). Do not duplicate global publisher blocks inside individual pages.
* **Page `<head>` (In-File):**
  * **Relationships:** `<link rel="up" href="..." title="..." />` (used by `<peer-page-indexer>` and to auto-populate `BreadcrumbList` JSON-LD in CMS editors; cross-site links use the `title` attribute) and `<link rel="canonical" href="..." />`. Next/previous ordering comes from `_WOOSH_/sitemap.html`.
  * **SEO & Social:** `<title>`, `<meta name="description">`, Open Graph (`og:*`), and Twitter Card meta tags.
  * **Page JSON-LD (`#woosh-jsonld-graph`):** `<script type="application/ld+json" id="woosh-jsonld-graph">` using `"@graph"` to describe the page entity (`WebPage`, `Article`, `BlogPosting`) with `headline`, `description`, `image`, `datePublished`, `dateModified`, `author`, `mainEntityOfPage`, and `breadcrumb: { "@id": "...#breadcrumb" }`, paired with the page's `BreadcrumbList` node.
  * **Editing:** Editor Mode provides a safe metadata form with Autofill (`<woosh-meta-plugin>`) and `rel="up"` breadcrumb population; Social Mode exposes inline breadcrumb sync; Admin Mode unlocks full generic `<head>` editing (`<woosh-head-editor>`).

## 2. Required DOM Structure & Components
* **Partials:** `<include-html src="/assets/nav.html">` inside `<header>` and `<include-html src="/assets/footer.html">` inside `<footer>` (root-relative `/assets/...` paths avoid broken links in nested folders).
* **Layout & Discovery Tags:** `<auto-page-title>`, `<jsonld-breadcrumblist>`, `<dynamic-indexer folder="...">`, `<peer-page-indexer target="...">`. *(Note: `<auto-breadcrumbs>` in `plugins/site/Breadcrumbs.js` is deprecated in favor of `<jsonld-breadcrumblist>` and kept registered only for backward compatibility.)*
* **Editable Content Zone:** A single `<block-editor id="woosh-editable-content">` per page (plus optional `<form data-woosh-form>` elements managed by `<form-editor>`).
* **Authoring Mounts:** When `woosh.editMode` is `"true"`, `_WOOSH_/lib/engine.js` lazy-loads `_WOOSH_/CMS/cms.js` and mounts `<woosh-ui>` plus isolated Shadow DOM plugins (`<woosh-meta-plugin>`, `<woosh-source-studio>`, `<woosh-page-actions>`, `<woosh-cf-publisher>`, `<woosh-git-persister>`) communicating strictly via DOM `CustomEvent`s.

## 3. Script Entry Point & Hosting
* **Single Module Include:** `<script type="module" src="/_WOOSH_/woosh.js"></script>` loads `/_WOOSH_/plugins/register.js` for built-site Web Components and checks Edit Mode safely (deleting `_WOOSH_/CMS/` on production leaves public sites intact).
* **Serving & Precaching:** Copy `_WOOSH_/` into any static host root or run `node _WOOSH_/server.js` (zero build step, zero external npm packages). Regenerate root-scoped `/woosh-sw.js` from `_WOOSH_/CMS/config.html` (`_WOOSH_/lib/swGenerator.js`) to support local offline preview without custom `Service-Worker-Allowed` headers.

## 4. Save Serialization Flow
Clicking **Persist** executes: `getCleanHTML()` (stripping CMS attributes/artifacts and syncing metadata + `<block-editor>`/`<form>` state) &rarr; `saveFileSmart()` &rarr; `generateSitemap()` (updating `_WOOSH_/sitemap.html`, `sitemap.xml`, and `feed.xml`).

