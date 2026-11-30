# 🌐 Project Context Summary: WOOSH CMS (V2 - Metadata Driven)

This document provides a high-level architectural overview of the WOOSH CMS system, designed to create editable, content-managed static websites. The core principle is **Metadata Ownership**: page-specific metadata and relationships must reside *within* the page's HTML structure itself, while global settings are centralized.

## 🎯 Project Goal
To build a self-contained, highly editable static website template where content blocks (Navigation, Main Body, Footer) can be edited in real-time by an end-user. The system must generate a complete, ordered `sitemap.xml` based on metadata found *on* each page.

## 📂 Directory Structure Overview
The project serves static content from `www/` and is organized into two main areas:

1.  **Served Site Root (`www/index.html`, `www/assets/`, `www/woosh-sw.js`)**: Contains the site's landing page, root-scoped Service Worker, and shared static fragments (`nav.html`, `footer.html`, `sidebar.html`) loaded dynamically via `<include-html>`.
2.  **`www/_WOOSH_/`**: Acts as the **System Folder**. Houses the unified base entry loader (`woosh.js`), built-site libraries (`lib/`), built-site Web Component plugins (`plugins/site/` and `plugins/woosh/`), the docs & starter site (`site/` and `site/blank/index.html`), and the deletable CMS authoring subsystem (`CMS/` containing the CMS engine, CMS plugins, admin pages, and Worker packages):
    *   **Global Config & Sitemap:** `_WOOSH_/sitemap.html` stores site-wide configuration (`#woosh-site-config`, `#woosh-global-jsonld`) and static navigation data as the single source of truth.

## 🧱 Data Ownership & Metadata Strategy (CRITICAL)
The system employs a strict dual-tier metadata architecture separating global site context from page-level metadata:

*   **Page Content/SEO & Page-Specific JSON-LD:** All page-specific metadata (Title, Description, Open Graph tags, Twitter tags, hierarchical `rel="up"`, and page-level JSON-LD like `Article` or `WebPage` with `headline`, `image`, `datePublished`, `dateModified`, page author, and `mainEntityOfPage`) **MUST** be declared directly within the `<head>` of each HTML page (e.g., `blank/index.html`). Peer page progression and Next/Prev navigation are inferred directly from page positions in `_WOOSH_/sitemap.html`. Global publisher and organization objects are intentionally excluded from page-level JSON-LD to avoid duplicate declarations.
*   **Global Settings & Global JSON-LD (Source of Truth):** Global variables (base URL, domain, sitemap paths, Atom feed, site title) and site-wide JSON-LD structured data (`WebSite`, `Organization`, global publisher details, logo, global author/founder) are centralized in `_WOOSH_/sitemap.html`.
*   **Central Administration:** `_WOOSH_/CMS/config.html` serves as the official administrative interface to configure global settings and edit the global JSON-LD metadata, establishing it as the authoritative source of truth.

## ⚙️ Core Workflow & Architecture
The workflow is defined by metadata extraction and centralized configuration:

1.  **Global Configuration:** Site administrators configure installation-wide parameters and global JSON-LD structured data via `_WOOSH_/CMS/config.html`. Changes are validated and saved into `_WOOSH_/sitemap.html` (`#woosh-site-config` and `#woosh-global-jsonld`).
2.  **Initialization:** A WOOSH page (e.g. `blank/index.html`) loads `/_WOOSH_/woosh.js`, which registers built-site plugins and safely lazy-loads `_WOOSH_/CMS/cms.js` if `editMode` is active in `nsstore` (`localStorage`). Deleting `_WOOSH_/CMS/` on production sites cleanly skips CMS authoring while preserving all built-site features.
3.  **Editing & Content Import:** Users edit content blocks within `<block-editor>` or use the **Import** tool (`#woosh-import-btn`) to import external HTML documents (`.html`, `.htm`, LibreOffice/Word exports). The system sanitizes office styling via `cleanLibreOfficeHTML()` before injecting the content into the editable buffer.
4.  **Metadata Editing:** When editing page metadata via the Meta Overlay, the editor focuses on page-specific fields (Title, Description, Social tags, and page-specific JSON-LD `Article`/`WebPage`), inheriting global publisher and site schema from the global configuration.
5.  **Persistence (Save):** When saving, the system captures:
    a. **Content State:** The current HTML of all editable blocks.
    b. **Metadata State:** All meta tags, relationship attributes (`rel`), and page-specific JSON-LD in the `<head>`.
6.  **Sitemap & Syndication Feed Generation:** When saving or publishing, the system automatically aggregates page metadata to update:
    a. `_WOOSH_/sitemap.html`: The HTML sitemap and central configuration source of truth (including global JSON-LD).
    b. `sitemap.xml`: Standard search engine sitemap (sitemaps.org standard) — **This is the primary source of truth for ordering, implemented by web components.**
    c. `feed.xml`: Atom 1.0 syndication feed for subscribers and feed readers.

## 🛠️ Technical Focus Areas for Improvement
1.  **Metadata Parsing Utility:** A dedicated utility function within the JS logic to reliably read all `<meta>` tags from any given HTML string/DOM element.
2.  **Sitemap & Feed Aggregation Logic:** `generateSitemap()` systematically scans all known page sources, extracts metadata, and builds HTML sitemaps, search engine XML sitemaps, and Atom syndication feeds.


