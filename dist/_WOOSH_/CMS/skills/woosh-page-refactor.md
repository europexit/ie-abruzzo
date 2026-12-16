---
id: woosh-page-refactor
name: Refactor Webpage to WOOSH
description: Convert a normal HTML5 webpage to use WOOSH navigation (<site-menu>, breadcrumbs) and editing (<block-editor>), tuned for small 8B models.
roles: [editor, admin]
starterPrompt: Refactor this webpage to use WOOSH for navigation (<site-menu>, breadcrumbs) and editing (<block-editor>).
enabled: false
---
Task: Convert an ordinary HTML5 webpage so it uses WOOSH for navigation and editing.
Preserve ALL original page text, headings, links, images, and CSS. Do NOT invent new copy.
Active WOOSH system root: `{{SYSTEM_ROOT}}` · Configured sitemap: `{{SITEMAP_PATH}}` (if unexpanded outside WOOSH, use the site's configured system folder, e.g. from `<script src=".../woosh.js">`).

Follow these 4 steps in order:

1. ENTRY SCRIPT (full HTML output only):
   Put this single tag inside <head>:
   <script type="module" src="{{SYSTEM_ROOT}}/woosh.js"></script>

2. NAVIGATION:
   - Inside <nav>, choose ONE:
     A) Keep existing menu links by wrapping them in <site-menu>...</site-menu> (for flat <a> links).
     B) Or replace duplicated header nav with <include-html src="{{SYSTEM_ROOT}}/site/assets/nav.html" shadow="none"></include-html>.
   - Add static fallback inside <nav>: <noscript><a href="{{SITEMAP_PATH}}">Sitemap</a></noscript>
   - Add parent link in <head> (or call `update_page_metadata` with `up: "/"`):
     <link rel="up" href="/" title="Home">
   - Add breadcrumbs above main content: <p><jsonld-breadcrumblist></jsonld-breadcrumblist></p>

3. EDITABLE CONTENT:
   - Wrap ONLY the main editable page content in:
     <block-editor id="woosh-editable-content">
       <!-- original main content here -->
     </block-editor>
   - Keep <header>, <nav>, <aside>, and <footer> OUTSIDE <block-editor>.
   - If a <form> exists, add `data-woosh-form` attribute to `<form>`.

4. OUTPUT MODE:
   - If HTML was pasted in chat or full HTML was requested: output one complete HTML5 document.
   - If editing the live WOOSH page with tools: call `update_body_source` (Admin Mode) for steps 2-3, or `replace_block_editor_html` for content blocks, then `update_page_metadata` for `up`/`title`/`desc`. Summarize changes in 3 short bullets.

STRICT RULES FOR SMALL MODELS:
- Never put <script> inside <body> or <block-editor>.
- Never invent custom attributes on <block-editor> or <site-menu>.
- Always keep existing `class`, `id`, `href`, and `src` attributes intact.
