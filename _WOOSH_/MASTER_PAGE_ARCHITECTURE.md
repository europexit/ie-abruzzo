# 📄 Master Page Architecture & Requirements
**Target Template:** `blank/index.html`

This document details the site structure, defaults, and configuration required for `blank/index.html` to function as the master template and properly integrate into the Woosh SmartPage sitemap generation and metadata system.

## 1. Dual-Tier Metadata Architecture (Split JSON-LD & Metadata Ownership)
According to the **Metadata Ownership** strategy in the project context, metadata is separated into two distinct tiers: **Page-Specific Metadata** (stored directly in the HTML `<head>`) and **Global Metadata** (centralized in `_WOOSH_/sitemap.html` and edited via `_WOOSH_/smartpage/config.html`).

### A. Global Metadata (Site Source of Truth)
*   **Editor & Single Source of Truth:** `_WOOSH_/smartpage/config.html` is the designated interface to edit global site metadata and JSON-LD structured data.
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
*   `<link rel="prev" href="..." />` & `<link rel="next" href="..." />`: Define the progression of peer pages.
*   `<link rel="canonical" href="..." />`: Prevents duplicate content issues.

#### Standard SEO & Social Graph
*   Standard `<title>` and `<meta name="description">`.
*   Open Graph (`og:url`, `og:title`, `og:image`, `article:published_time`, etc.) and Twitter Card meta tags.

#### Page-Specific JSON-LD Structured Data
*   `<script type="application/ld+json">`: Describes exclusively the document-level entity (`Article`, `WebPage`, or `BlogPosting`).
*   **Included Fields:** `headline`, `description`, `image`, `datePublished`, `dateModified`, `author` (Person/Organization specific to the article), and `mainEntityOfPage`.
*   **Excluded Fields:** Global `publisher` / `Organization` branding and website-wide schema, which are inherited from the global site configuration edited in `config.html`.
*   *Note: The SmartPage system includes an "Autofill" feature in the Meta Overlay that can populate empty OG/Twitter/JSON-LD tags based on the primary Title and Description.*

## 2. Required DOM Structure & Components
The `empty.html` template acts as a shell for several custom Web Components that dynamically render content based on the metadata defined above:

### Includes for Static Blocks
*   `<include-html src="/assets/include/header.html" shadow="none"></include-html>` for the header.
*   `<include-html src="../assets/include/footer.html"></include-html>` for the footer. *(Note: Standardizing these to use absolute paths like `/assets/...` prevents broken links when pages are deeply nested).*

### Dynamic UI Elements
*   `<auto-page-title></auto-page-title>`: Automatically extracts the `<h1>` from the page metadata or content.
*   `<auto-breadcrumbs root-label="Home"></auto-breadcrumbs>`: Generates breadcrumb links automatically by tracing the `rel="up"` link recursively.

### The Editable Core
*   `<block-editor id="woosh-editable-content">`: This is the designated zone for content editing. The `SmartPageComponent.js` explicitly looks for this ID to enable inline editing, undo/redo, and source editing.

### The CMS Engine
*   `<smart-page-ui></smart-page-ui>`: This is the actual Web Component that encapsulates the entire Woosh SmartPage CMS. When the page detects that `WooshEditMode` is active in `localStorage`, the `SmartPageComponent.js` script dynamically loads and registers this custom element. Once initialized, the `<smart-page-ui>` component attaches its own isolated Shadow DOM to this tag. This Shadow DOM houses the floating toolbar, document import controls (`#woosh-import-btn` for importing external HTML documents into `#woosh-editable-content` with automatic Office/LibreOffice sanitization), metadata editor modal, source editor overlay, clone page dialogues, and sitemap generation triggers. By using the Shadow DOM, the CMS completely avoids polluting or conflicting with the page's actual CSS styles.

## 3. Script & Configuration Dependencies
For the master page to "wake up" and become editable, it relies on global scripts and configurations:

### Component Registry
*   `<script type="module" src="../_WOOSH_/components/register.js"></script>` must be loaded to define custom elements like `<include-html>`, `<block-editor>`, etc.

### Conditional CMS Engine Load
*   The inline script that checks `localStorage.getItem('WooshEditMode') === 'True'` lazily loads `SmartPageComponent.js` and `ionicons.esm.js`. This ensures normal visitors receive zero JS bloat from the CMS.

### Global Config & Sitemap (`_WOOSH_/sitemap.html` & `config.html`)
*   The `_WOOSH_/sitemap.html` file resides in the system folder (same directory as `woosh.js`) and acts as the consolidated source of truth.
*   The `_WOOSH_/smartpage/config.html` page provides the administrative interface for editing global site settings and **Global JSON-LD metadata** (WebSite / Organization / Publisher schema).
*   It defines global defaults (base URL, domain, site title, system folder, global JSON-LD) and holds static navigation links for user agents.

## 4. How it Fits the Sitemap Generator Workflow
When a user finishes editing a page based on `blank/index.html` and clicks **Save**:
1.  **Serialization:** The `getCleanHTML()` lib cleans up the DOM (removing contenteditable attributes, temporary UI elements).
2.  **Persistence:** It saves the static HTML to the filesystem.
3.  **Sitemap Trigger:** The `saveBtn` listener immediately fires `generateSitemap()`.
4.  **Aggregation:** The sitemap logic scans this new file, reads its `<link rel="next">` and `<link rel="prev">` tags, and injects it into the global `sitemap.xml` map, ensuring the new file is immediately discoverable.
