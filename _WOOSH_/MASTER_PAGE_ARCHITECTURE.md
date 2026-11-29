# 📄 Master Page Architecture & Requirements
**Target Template:** `blank/index.html`

This document details the site structure, defaults, and configuration required for `blank/index.html` to function as the master template and properly integrate into the Woosh SmartPage sitemap generation and metadata system.

## 1. Dual-Tier Metadata Architecture (Split JSON-LD & Metadata Ownership)
According to the **Metadata Ownership** strategy in the project context, metadata is separated into two distinct tiers: **Page-Specific Metadata** (stored directly in the HTML `<head>`) and **Global Metadata** (centralized in `_WOOSH_/sitemap.html` and edited via `_WOOSH_/CMS/config.html`).

### A. Global Metadata (Site Source of Truth)
*   **Editor & Single Source of Truth:** `_WOOSH_/CMS/config.html` is the designated interface to edit global site metadata and JSON-LD structured data.
*   **Persistence:** Global metadata is stored inside `_WOOSH_/sitemap.html` (within `<script id="woosh-site-config" type="application/json">` and `<script id="woosh-global-jsonld" type="application/ld+json">`).
*   **Scope:** Contains installation-wide Schema.org structured data:
    *   Site-level entity (`@type: "WebSite"` or `"Organization"`).
    *   Global Publisher specifications (`publisher.name`, `publisher.type`, `publisher.logo`).
    *   Global author/founder info, canonical site `baseUrl`, and domain.
    *   This eliminates redundancy by preventing global publisher/organization objects from being duplicated across every individual static page.

### B. Mandatory Page-Specific In-File Metadata (In Page HEAD)
For `blank/index.html` to be a valid master page that the sitemap generator and UI components can use, its `<head>` must contain strictly page-specific metadata:

#### Relationship Tags (Managed by web components)
*   `<link rel="up" href="..." />`: Defines the parent directory/page. Used by the `<auto-breadcrumbs>` component.
*   `<link rel="canonical" href="..." />`: Prevents duplicate content issues.
*   *Note on Page Progression:* Next and Previous page order is inferred directly from the sequence in `_WOOSH_/sitemap.html` (re-orderable via `<sitemap-editor>`).

#### Standard SEO & Social Graph
*   Standard `<title>` and `<meta name="description">`.
*   Open Graph (`og:url`, `og:title`, `og:image`, `article:published_time`, etc.) and Twitter Card meta tags.

#### Page-Specific JSON-LD Structured Data
*   `<script type="application/ld+json">`: Describes exclusively the document-level entity (`Article`, `WebPage`, or `BlogPosting`).
*   **Included Fields:** `headline`, `description`, `image`, `datePublished`, `dateModified`, `author` (Person/Organization specific to the article), and `mainEntityOfPage`.
*   **Excluded Fields:** Global `publisher` / `Organization` branding and website-wide schema, which are inherited from the global site configuration edited in `config.html`.
*   *Note: The SmartPage system includes an "Autofill" feature in the Meta Overlay that can populate empty OG/Twitter/JSON-LD tags based on the primary Title and Description.*

## 2. Required DOM Structure & Components
The `blank/index.html` template acts as a shell for several custom Web Components that dynamically render content based on the metadata defined above:

### Includes for Static Blocks
*   `<include-html src="/assets/nav.html"></include-html>` (wrapped in `<header>`) for navigation.
*   `<include-html src="/assets/footer.html"></include-html>` (wrapped in `<footer>`) for the footer. *(Note: Standardizing these to use root-relative paths like `/assets/...` prevents broken links when pages are deeply nested).*

### Dynamic UI Elements
*   `<auto-page-title></auto-page-title>`: Automatically extracts the `<h1>` from the page metadata or content.
*   `<auto-breadcrumbs root-label="Home"></auto-breadcrumbs>`: Generates breadcrumb links automatically by tracing the `rel="up"` link recursively.
*   `<dynamic-indexer folder="..." start="...">`: Indexes pages residing in the **same folder** (e.g., all articles inside `/news/a/`), strictly ordered by their position in `sitemap.xml`.
*   `<peer-page-indexer target="...">`: Complement to `<dynamic-indexer>`. Given a target page (e.g. `foo/bar/a/index.html`), indexes all peer sections on the **same level** (e.g. `foo/bar/*/index.html`) that share the same `link rel="up"` destination. Ordered strictly by position in `sitemap.xml`.

### The Editable Core
*   `<block-editor id="woosh-editable-content">`: This is the designated zone for content editing. The `CMS/engine/SmartPageEngine.js` + `CMS/plugins/BlockEditor.js` plugins coordinate via DOM events to enable inline block editing, HTML/Markdown editing, undo/redo, and version history.

### The CMS Engine
*   `<smart-page-ui></smart-page-ui>`: This is the coordinator Web Component inside deletable `_WOOSH_/CMS/` that orchestrates Woosh SmartPage authoring. When the page detects that `editMode` is active in `nsstore` (namespace `"woosh"` in `localStorage`), `_WOOSH_/lib/engine.js` dynamically loads `_WOOSH_/CMS/cms.js` (gracefully ignored if `_WOOSH_/CMS/` is deleted on production sites) and mounts `<smart-page-ui>` alongside CMS plugins (`<woosh-meta-plugin>`, `<woosh-page-actions>`, `<woosh-cf-publisher>`, `<woosh-git-persister>`). By using isolated Shadow DOM and DOM `CustomEvent`s, the CMS avoids polluting or conflicting with the page's CSS or built-site components.

## 3. Script & Configuration Dependencies
For the master page to "wake up" and become editable, it relies on global scripts and configurations:

### Unified Loader & Plugin Registry
*   `<script type="module" src="/_WOOSH_/woosh.js"></script>` loads `/_WOOSH_/plugins/register.js` to define built-site Web Components (`plugins/site/` and `plugins/woosh/`) and initializes the base engine.

### Conditional CMS Engine Load
*   The base engine (`_WOOSH_/lib/engine.js`) checks `editMode` in `nsstore` and safely lazy-loads `_WOOSH_/CMS/cms.js`. Deleting `_WOOSH_/CMS/` on production sites leaves all built-site features fully functional.

### Zero-Dependency Distribution & Serving (`_WOOSH_/server.js` & `/woosh-sw.js`)
*   Copying `_WOOSH_/` onto any target site installs the complete framework with zero `npm install` and zero build step.
*   Run `node _WOOSH_/server.js` for the bundled zero-dependency Node.js server (static files, clean extensionless HTML routes, `/_woosh_sw_precache_list`, and optional local CMS sandboxes), or deploy to any plain static HTTP host.
*   `/woosh-sw.js` stays at the site root (`/`) so its natural origin scope covers all pages without custom `Service-Worker-Allowed` HTTP headers, and can be regenerated anytime from `_WOOSH_/CMS/config.html` (`_WOOSH_/lib/swGenerator.js`).

### Global Config & Sitemap (`_WOOSH_/sitemap.html` & `_WOOSH_/CMS/config.html`)
*   The `_WOOSH_/sitemap.html` file resides in the system folder (same directory as `woosh.js`) and acts as the consolidated source of truth.
*   The `_WOOSH_/CMS/config.html` page provides the administrative interface for editing global site settings, regenerating `/woosh-sw.js`, and configuring **Global JSON-LD metadata** (WebSite / Organization / Publisher schema).
*   It defines global defaults (base URL, domain, site title, system folder, global JSON-LD) and holds static navigation links for user agents.

## 4. How it Fits the Sitemap Generator Workflow
When a user finishes editing a page based on `blank/index.html` and clicks **Save**:
1.  **Serialization:** The `getCleanHTML()` lib cleans up the DOM (removing contenteditable attributes, temporary UI elements).
2.  **Persistence:** It saves the static HTML to the filesystem.
3.  **Sitemap Trigger:** The `saveBtn` listener immediately fires `generateSitemap()`.
4.  **Aggregation:** The sitemap logic scans this new file, preserves explicit sequence in `_WOOSH_/sitemap.html`, and injects it into `sitemap.xml`, ensuring the new file is immediately discoverable and accessible in sequential indexers.
