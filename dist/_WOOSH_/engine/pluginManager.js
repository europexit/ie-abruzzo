/**
 * @file pluginManager.js
 * @module woosh/engine/pluginManager
 * @description Zero-DOM modular plugin catalog and persisted enable/disable preferences.
 * Separates the Core Engine from Vanilla standalone plugins, WOOSH-aware built-site plugins,
 * and CMS authoring plugins, storing toggle state cleanly in `localStorage["woosh.pluginPrefs"]`.
 * @license AGPL-3.0-only
 */

export const PLUGIN_PREFS_KEY = "woosh.pluginPrefs";

export const PLUGIN_TIERS = Object.freeze(["engine", "vanilla", "woosh", "cms"]);

/**
 * Canonical catalog of engine components and modular no-build vanilla-JS plugins.
 * Paths are relative to `_WOOSH_/`.
 * @type {ReadonlyArray<Object>}
 */
export const PLUGIN_CATALOG = Object.freeze([
  // ── Engine ──────────────────────────────────────────────────────────────────
  {
    id: "cms-woosh-engine",
    name: "WOOSH Engine Toolbar",
    tier: "engine",
    tagName: "woosh-ui",
    entry: "CMS/engine/WooshEngine.js",
    readme: "engine/README.md",
    test: "engine/pluginManager.test.js",
    description: "Core authoring toolbar, edit mode & role switcher, Save/Publish coordinator, and Plugin Manager trigger.",
    dependencies: [],
    events: [
      "woosh:edit-mode-change",
      "woosh:edit-role-change",
      "woosh:orig-change",
      "woosh:open-plugin-manager",
      "woosh:persist-commit",
    ],
    toggleable: false,
    enabledByDefault: true,
    hasFolder: false,
  },

  // ── Vanilla Plugins (Zero Engine / _WOOSH_/lib Dependencies) ────────────────
  {
    id: "vanilla-copyable-field",
    name: "Copyable Field",
    tier: "vanilla",
    tagName: "copyable-field",
    entry: "plugins/vanilla/copyable-field/CopyableField.js",
    readme: "plugins/vanilla/copyable-field/README.md",
    test: "plugins/vanilla/copyable-field/CopyableField.test.js",
    description: "Standalone inline click-to-copy field with clipboard fallback and visual feedback.",
    dependencies: [],
    events: ["copyable-field:copied"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-double-tap",
    name: "Double Tap",
    tier: "vanilla",
    tagName: "double-clickable",
    entry: "plugins/vanilla/double-tap/DoubleTap.js",
    readme: "plugins/vanilla/double-tap/README.md",
    test: "plugins/vanilla/double-tap/DoubleTap.test.js",
    description: "Touch and pointer double-tap gesture detector emitting custom doubletap events.",
    dependencies: [],
    events: ["doubletap"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-fb-autopost",
    name: "Facebook Auto-Post",
    tier: "vanilla",
    tagName: "fb-autopost",
    entry: "plugins/vanilla/fb-autopost/FbAutoPost.js",
    readme: "plugins/vanilla/fb-autopost/README.md",
    test: "plugins/vanilla/fb-autopost/FbAutoPost.test.js",
    description: "Manages user-imported Facebook Page Access Tokens in sessionStorage or localStorage and publishes comments via Graph API v25.0.",
    dependencies: [],
    events: ["fb-token-change", "fb-post-success", "fb-post-error"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-flash-msg",
    name: "Flash Message",
    tier: "vanilla",
    tagName: "flash-msg",
    entry: "plugins/vanilla/flash-msg/FlashMsg.js",
    readme: "plugins/vanilla/flash-msg/README.md",
    test: "plugins/vanilla/flash-msg/FlashMsg.test.js",
    description: "Transient toast banner reading sessionStorage flashmsg entries and flash-msg DOM events.",
    dependencies: [],
    events: ["flash-msg"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-i18n-provider",
    name: "I18n Provider",
    tier: "vanilla",
    tagName: "i18n-provider",
    entry: "plugins/vanilla/i18n-provider/I18nProvider.js",
    readme: "plugins/vanilla/i18n-provider/README.md",
    test: "plugins/vanilla/i18n-provider/I18nProvider.test.js",
    description: "Multi-language translation engine and reactive <i18n-provider> Web Component.",
    dependencies: [],
    events: ["i18n-change"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-jsonld-breadcrumbs",
    name: "JSON-LD Breadcrumbs",
    tier: "vanilla",
    tagName: "jsonld-breadcrumblist",
    entry: "plugins/vanilla/jsonld-breadcrumbs/JsonLdBreadcrumbs.js",
    readme: "plugins/vanilla/jsonld-breadcrumbs/README.md",
    test: "plugins/vanilla/jsonld-breadcrumbs/JsonLdBreadcrumbs.test.js",
    description: "Generates visible accessible breadcrumb nav and schema.org BreadcrumbList JSON-LD.",
    dependencies: [],
    events: ["breadcrumbs:refresh", "woosh:meta-updated"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-page-title",
    name: "Page Title",
    tier: "vanilla",
    tagName: "auto-page-title",
    entry: "plugins/vanilla/page-title/PageTitle.js",
    readme: "plugins/vanilla/page-title/README.md",
    test: "plugins/vanilla/page-title/PageTitle.test.js",
    description: "Synchronizes document <title> into inline custom element headings.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-paypal-button",
    name: "PayPal Button",
    tier: "vanilla",
    tagName: "paypal-button",
    entry: "plugins/vanilla/paypal-button/PayPalButton.js",
    readme: "plugins/vanilla/paypal-button/README.md",
    test: "plugins/vanilla/paypal-button/PayPalButton.test.js",
    description: "Renders PayPal checkout links and SDK buttons with strict URL validation.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-seo-auditor",
    name: "SEO Auditor",
    tier: "vanilla",
    tagName: "seo-auditor",
    entry: "plugins/vanilla/seo-auditor/SeoAuditor.js",
    readme: "plugins/vanilla/seo-auditor/README.md",
    test: "plugins/vanilla/seo-auditor/SeoAuditor.test.js",
    description: "Client-side technical SEO, metadata, structured data, and readability analyzer.",
    dependencies: [],
    events: ["seo-audit:complete"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-site-menu",
    name: "Site Menu",
    tier: "vanilla",
    tagName: "site-menu",
    entry: "plugins/vanilla/site-menu/SiteMenu.js",
    readme: "plugins/vanilla/site-menu/README.md",
    test: "plugins/vanilla/site-menu/SiteMenu.test.js",
    description: "Responsive navigation menu with mobile drawer, active route highlights, and theme switcher slot.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-slide-show",
    name: "Slide Show",
    tier: "vanilla",
    tagName: "slide-show",
    entry: "plugins/vanilla/slide-show/SlideShow.js",
    readme: "plugins/vanilla/slide-show/README.md",
    test: "plugins/vanilla/slide-show/SlideShow.test.js",
    description: "Zero-dependency responsive media carousel with keyboard, touch, and timer controls.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-social-share-buttons",
    name: "Social Share Buttons",
    tier: "vanilla",
    tagName: "social-share-buttons",
    entry: "plugins/vanilla/social-share-buttons/SocialShareButtons.js",
    readme: "plugins/vanilla/social-share-buttons/README.md",
    test: "plugins/vanilla/social-share-buttons/SocialShareButtons.test.js",
    description: "Native Web Share API and social platform sharing bar for built pages.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-stripe-button",
    name: "Stripe Button",
    tier: "vanilla",
    tagName: "stripe-button",
    entry: "plugins/vanilla/stripe-button/StripeButton.js",
    readme: "plugins/vanilla/stripe-button/README.md",
    test: "plugins/vanilla/stripe-button/StripeButton.test.js",
    description: "Secure Stripe Payment Link and Buy Button renderer with HTTPS host checks.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-svg-icon",
    name: "SVG Icon",
    tier: "vanilla",
    tagName: "svg-icon",
    entry: "plugins/vanilla/svg-icon/SvgIcon.js",
    readme: "plugins/vanilla/svg-icon/README.md",
    test: "plugins/vanilla/svg-icon/SvgIcon.test.js",
    description: "Inlines same-origin SVG icon assets with timeout protection and DOM caching.",
    dependencies: [],
    events: [],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "vanilla-theme-switcher",
    name: "Theme Switcher",
    tier: "vanilla",
    tagName: "theme-switcher",
    entry: "plugins/vanilla/theme-switcher/ThemeSwitcher.js",
    readme: "plugins/vanilla/theme-switcher/README.md",
    test: "plugins/vanilla/theme-switcher/ThemeSwitcher.test.js",
    description: "Toggles light/dark data-theme attribute and persists user selection in localStorage.",
    dependencies: [],
    events: ["theme-change"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },

  // ── WOOSH-Aware Plugins (Engine & Event-Bus Adapters) ───────────────────────
  {
    id: "woosh-flash-msg-adapter",
    name: "Flash Message Adapter",
    tier: "woosh",
    tagName: null,
    entry: "plugins/woosh/flash-msg-adapter/FlashMsgAdapter.js",
    readme: "plugins/woosh/flash-msg-adapter/README.md",
    test: "plugins/woosh/flash-msg-adapter/FlashMsgAdapter.test.js",
    description: "Bridges WOOSH Base Engine `woosh:flash` events to vanilla `<flash-msg>` components.",
    dependencies: ["vanilla-flash-msg"],
    events: ["woosh:flash", "flash-msg"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "woosh-include-html",
    name: "Include HTML",
    tier: "woosh",
    tagName: "include-html",
    entry: "plugins/woosh/include-html/IncludeHtml.js",
    readme: "plugins/woosh/include-html/README.md",
    test: "plugins/woosh/include-html/IncludeHtml.test.js",
    description: "Renders shared HTML fragments cleanly and preserves `<include-html>` source tags in Orig saves.",
    dependencies: [],
    events: ["woosh:fragment-updated", "woosh:orig-change", "woosh:before-save"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "woosh-indexer",
    name: "Directory Indexer",
    tier: "woosh",
    tagName: "dynamic-indexer",
    entry: "plugins/woosh/indexer/Indexer.js",
    readme: "plugins/woosh/indexer/README.md",
    test: "plugins/woosh/indexer/Indexer.test.js",
    description: "Renders sortable, filterable directory cards from sitemap data and preserves Orig tags.",
    dependencies: [],
    events: ["woosh:sitemap-generated", "woosh:orig-change", "woosh:before-save"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "woosh-meta-fallbacks",
    name: "Meta Fallbacks",
    tier: "woosh",
    tagName: "meta-fallbacks",
    entry: "plugins/woosh/meta-fallbacks/MetaFallbacks.js",
    readme: "plugins/woosh/meta-fallbacks/README.md",
    test: "plugins/woosh/meta-fallbacks/MetaFallbacks.test.js",
    description: "Synthesizes fallback description and OpenGraph metadata before serialization.",
    dependencies: [],
    events: ["woosh:before-save"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "woosh-page-mesh-search",
    name: "PageMesh Search",
    tier: "woosh",
    tagName: "page-mesh-search",
    entry: "plugins/woosh/page-mesh-search/PageMeshSearch.js",
    readme: "plugins/woosh/page-mesh-search/README.md",
    test: "plugins/woosh/page-mesh-search/PageMeshSearch.test.js",
    description: "Client-side decentralized full-text search across sharded `_pm.json` page indexes.",
    dependencies: [],
    events: ["woosh:sitemap-generated", "woosh:orig-change", "woosh:before-save"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "woosh-peer-page-indexer",
    name: "Peer Page Indexer",
    tier: "woosh",
    tagName: "peer-page-indexer",
    entry: "plugins/woosh/peer-page-indexer/PeerPageIndexer.js",
    readme: "plugins/woosh/peer-page-indexer/README.md",
    test: "plugins/woosh/peer-page-indexer/PeerPageIndexer.test.js",
    description: "Lists sibling peer pages in the current section directory from sitemap metadata.",
    dependencies: [],
    events: ["woosh:sitemap-generated", "woosh:orig-change", "woosh:before-save"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },
  {
    id: "woosh-seo-auditor-adapter",
    name: "SEO Auditor Adapter",
    tier: "woosh",
    tagName: "woosh-seo-auditor",
    entry: "plugins/woosh/seo-auditor-adapter/SeoAuditorAdapter.js",
    readme: "plugins/woosh/seo-auditor-adapter/README.md",
    test: "plugins/woosh/seo-auditor-adapter/SeoAuditorAdapter.test.js",
    description: "Connects `<seo-auditor>` to WOOSH save/meta lifecycle events during authoring.",
    dependencies: ["vanilla-seo-auditor"],
    events: ["woosh:after-save", "woosh:cms-ready"],
    toggleable: true,
    enabledByDefault: true,
    hasFolder: true,
  },

  // ── CMS Authoring Plugins ───────────────────────────────────────────────────
  {
    id: "cms-block-editor",
    name: "Block Editor",
    tier: "cms",
    tagName: "block-editor",
    entry: "CMS/plugins/block-editor/BlockEditor.js",
    readme: "CMS/plugins/block-editor/README.md",
    test: "CMS/plugins/block-editor/BlockEditor.test.js",
    description: "WYSIWYG rich-text, social-post, and code block authoring regions on the page.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:before-save", "woosh:content-dirty", "woosh:edit-mode-change"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: false,
    hasFolder: true,
  },
  {
    id: "cms-head-editor",
    name: "Head Editor",
    tier: "cms",
    tagName: "woosh-head-editor",
    entry: "CMS/plugins/head-editor/HeadEditor.js",
    readme: "CMS/plugins/head-editor/README.md",
    test: "CMS/plugins/head-editor/HeadEditor.test.js",
    description: "Interactive `<head>` metadata, social tags, styles, and scripts inspector dialog.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-meta-editor"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: false,
    hasFolder: true,
  },
  {
    id: "cms-meta-plugin",
    name: "Page Meta & SEO",
    tier: "cms",
    tagName: "woosh-meta-plugin",
    entry: "CMS/plugins/meta-plugin/MetaPlugin.js",
    readme: "CMS/plugins/meta-plugin/README.md",
    test: "CMS/plugins/meta-plugin/MetaPlugin.test.js",
    description: "Modal orchestrator pairing `<head-editor>` with `<seo-auditor>` and OpenGraph controls.",
    dependencies: ["cms-head-editor"],
    events: ["woosh:open-meta-editor", "woosh:close-overlays"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-source-studio",
    name: "Source Studio",
    tier: "cms",
    tagName: "woosh-source-studio",
    entry: "CMS/plugins/source-studio/SourceStudio.js",
    readme: "CMS/plugins/source-studio/README.md",
    test: "CMS/plugins/source-studio/SourceStudio.test.js",
    description: "Full HTML, body markup, stylesheet, and include fragment live code editor.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-source-studio", "woosh:body-source-updated", "woosh:css-updated"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-page-actions",
    name: "Page Actions",
    tier: "cms",
    tagName: "woosh-page-actions",
    entry: "CMS/plugins/page-actions/PageActionsPlugin.js",
    readme: "CMS/plugins/page-actions/README.md",
    test: "CMS/plugins/page-actions/PageActionsPlugin.test.js",
    description: "Handles creating, cloning, importing, exporting, deleting, and versioning pages.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-page-creator", "woosh:trigger-import", "woosh:trigger-download", "woosh:trigger-delete"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-base-url-editor",
    name: "Base URL Editor",
    tier: "cms",
    tagName: "base-url-editor",
    entry: "CMS/plugins/base-url-editor/BaseUrlEditor.js",
    readme: "CMS/plugins/base-url-editor/README.md",
    test: "CMS/plugins/base-url-editor/BaseUrlEditor.test.js",
    description: "Configures page `<base href>` paths and test preview base overrides.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-base-editor", "woosh:close-overlays"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-sitemap-editor",
    name: "Sitemap Editor",
    tier: "cms",
    tagName: "sitemap-editor",
    entry: "CMS/plugins/sitemap-editor/SitemapEditor.js",
    readme: "CMS/plugins/sitemap-editor/README.md",
    test: "CMS/plugins/sitemap-editor/SitemapEditor.test.js",
    description: "Visual sitemap tree editor regenerating `sitemap.html`, `sitemap.xml`, `feed.xml`, and indexes.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-sitemap-editor", "woosh:sitemap-generated"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-form-editor",
    name: "Form Editor",
    tier: "cms",
    tagName: "form-editor",
    entry: "CMS/plugins/form-editor/FormEditor.js",
    readme: "CMS/plugins/form-editor/README.md",
    test: "CMS/plugins/form-editor/FormEditor.test.js",
    description: "Visual editor for building, reordering, and configuring page HTML forms.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-form-editor", "woosh:close-overlays"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-asset-uploader",
    name: "Asset Uploader",
    tier: "cms",
    tagName: "woosh-asset-uploader",
    entry: "CMS/plugins/asset-uploader/AssetUploaderPlugin.js",
    readme: "CMS/plugins/asset-uploader/README.md",
    test: "CMS/plugins/asset-uploader/AssetUploaderPlugin.test.js",
    description: "Uploads images, PDFs, and media into OPFS staging and configured persistence backends.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-asset-uploader", "woosh:asset-uploaded"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-ai-panel",
    name: "AI Authoring Panel",
    tier: "cms",
    tagName: "woosh-ai-panel",
    entry: "CMS/plugins/ai-panel/AiPanelPlugin.js",
    readme: "CMS/plugins/ai-panel/README.md",
    test: "CMS/plugins/ai-panel/AiPanelPlugin.test.js",
    description: "Optional BYO-key AI copywriting and markup helper panel inside the CMS.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-ai-panel", "woosh:close-overlays"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-cf-publisher",
    name: "Cloudflare Publisher",
    tier: "cms",
    tagName: "woosh-cf-publisher",
    entry: "CMS/plugins/cf-publisher/CfPublisherPlugin.js",
    readme: "CMS/plugins/cf-publisher/README.md",
    test: "CMS/plugins/cf-publisher/CfPublisherPlugin.test.js",
    description: "Optional publish adapter pushing pending staged files to an authenticated Cloudflare Worker.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-publish", "woosh:query-publish-targets", "woosh:publish-batch-target"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-git-persister",
    name: "Git Persister",
    tier: "cms",
    tagName: "woosh-git-persister",
    entry: "CMS/plugins/git-persister/GitPersisterPlugin.js",
    readme: "CMS/plugins/git-persister/README.md",
    test: "CMS/plugins/git-persister/GitPersisterPlugin.test.js",
    description: "Optional commit/push adapter committing pending changes via configured Git Worker.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:query-publish-targets", "woosh:publish-batch-target"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
  {
    id: "cms-sri-generator",
    name: "SRI Integrity Generator",
    tier: "cms",
    tagName: "woosh-sri-generator",
    entry: "CMS/plugins/sri-generator/SriGeneratorPlugin.js",
    readme: "CMS/plugins/sri-generator/README.md",
    test: "CMS/plugins/sri-generator/SriGeneratorPlugin.test.js",
    description: "Computes SHA-384 SRI checksums and builds Import Map integrity & module script <head> snippets.",
    dependencies: ["cms-woosh-engine"],
    events: ["woosh:open-sri-generator", "woosh:close-overlays"],
    toggleable: true,
    enabledByDefault: true,
    autoMount: true,
    hasFolder: true,
  },
]);

function resolveStorage(storage = null) {
  if (storage) return storage;
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage;
  } catch {}
  return null;
}

/**
 * Returns catalog entries optionally filtered by tier (`"engine" | "vanilla" | "woosh" | "cms"`).
 * @param {"engine"|"vanilla"|"woosh"|"cms"|null} [tier=null]
 * @returns {Array<Object>}
 */
export function getPluginCatalog(tier = null) {
  if (!tier || tier === "all") return [...PLUGIN_CATALOG];
  return PLUGIN_CATALOG.filter((p) => p.tier === tier);
}

/**
 * Finds a catalog entry by ID.
 * @param {string} id
 * @returns {Object|null}
 */
export function getPluginById(id) {
  const key = String(id || "").trim();
  if (!key) return null;
  return PLUGIN_CATALOG.find((p) => p.id === key) || null;
}

/**
 * Reads persisted plugin preferences (`{ disabledIds: string[] }`) from storage.
 * Locked (`toggleable: false`) plugin IDs are automatically stripped.
 * @param {Pick<Storage, "getItem">|null} [storage=null]
 * @returns {{ disabledIds: string[] }}
 */
export function getPluginPrefs(storage = null) {
  const adapter = resolveStorage(storage);
  if (!adapter) return { disabledIds: [] };
  try {
    const raw = adapter.getItem(PLUGIN_PREFS_KEY);
    if (!raw) return { disabledIds: [] };
    const parsed = JSON.parse(raw);
    const ids = Array.isArray(parsed?.disabledIds) ? parsed.disabledIds : [];
    const valid = [];
    for (const id of ids) {
      const meta = getPluginById(id);
      if (meta && meta.toggleable !== false && !valid.includes(meta.id)) {
        valid.push(meta.id);
      }
    }
    return { disabledIds: valid };
  } catch {
    return { disabledIds: [] };
  }
}

/**
 * Checks whether a plugin ID is currently enabled.
 * Locked/unknown IDs fall back to `true` for locked plugins, `false` for unknown IDs.
 * @param {string} id
 * @param {Pick<Storage, "getItem">|null} [storage=null]
 * @returns {boolean}
 */
export function isPluginEnabled(id, storage = null) {
  const meta = getPluginById(id);
  if (!meta) return false;
  if (meta.toggleable === false) return true;
  const prefs = getPluginPrefs(storage);
  return !prefs.disabledIds.includes(meta.id);
}

/**
 * Enables or disables a toggleable plugin ID in `localStorage["woosh.pluginPrefs"]`.
 * @param {string} id
 * @param {boolean} enabled
 * @param {Pick<Storage, "getItem"|"setItem">|null} [storage=null]
 * @returns {{ ok: boolean, id: string, enabled: boolean, disabledIds: string[], reason?: string }}
 */
export function setPluginEnabled(id, enabled, storage = null) {
  const meta = getPluginById(id);
  if (!meta) {
    return {
      ok: false,
      id: String(id || ""),
      enabled: false,
      disabledIds: getPluginPrefs(storage).disabledIds,
      reason: "Unknown plugin id.",
    };
  }
  if (meta.toggleable === false) {
    return {
      ok: false,
      id: meta.id,
      enabled: true,
      disabledIds: getPluginPrefs(storage).disabledIds,
      reason: "Core engine component cannot be disabled.",
    };
  }

  const prefs = getPluginPrefs(storage);
  const nextSet = new Set(prefs.disabledIds);
  const targetEnabled = Boolean(enabled);
  if (targetEnabled) {
    nextSet.delete(meta.id);
  } else {
    nextSet.add(meta.id);
  }
  const disabledIds = Array.from(nextSet);
  const adapter = resolveStorage(storage);
  if (adapter && typeof adapter.setItem === "function") {
    adapter.setItem(PLUGIN_PREFS_KEY, JSON.stringify({ disabledIds }));
  }
  return {
    ok: true,
    id: meta.id,
    enabled: targetEnabled,
    disabledIds,
  };
}

/**
 * Clears all custom plugin enable/disable overrides so all catalog plugins reset to enabled defaults.
 * @param {Pick<Storage, "removeItem"|"setItem">|null} [storage=null]
 * @returns {{ disabledIds: string[] }}
 */
export function resetPluginPrefs(storage = null) {
  const adapter = resolveStorage(storage);
  if (adapter) {
    if (typeof adapter.removeItem === "function") {
      adapter.removeItem(PLUGIN_PREFS_KEY);
    } else if (typeof adapter.setItem === "function") {
      adapter.setItem(PLUGIN_PREFS_KEY, JSON.stringify({ disabledIds: [] }));
    }
  }
  return { disabledIds: [] };
}

/**
 * Resolves catalog entries that are currently enabled, optionally filtered by tier or array of tiers.
 * @param {"engine"|"vanilla"|"woosh"|"cms"|Array<string>|null} [tier=null]
 * @param {Pick<Storage, "getItem">|null} [storage=null]
 * @returns {Array<Object>}
 */
export function resolveEnabledCatalogPlugins(tier = null, storage = null) {
  const list = Array.isArray(tier)
    ? PLUGIN_CATALOG.filter((p) => tier.includes(p.tier))
    : getPluginCatalog(tier);
  return list.filter((p) => isPluginEnabled(p.id, storage));
}

/**
 * Validates a plugin folder's `plugin.json` manifest structure.
 * @param {unknown} manifest
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validatePluginManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, errors: ["Manifest must be a JSON object."] };
  }
  if (!manifest.id || typeof manifest.id !== "string") errors.push("Missing string `id`.");
  if (!manifest.name || typeof manifest.name !== "string") errors.push("Missing string `name`.");
  if (!["vanilla", "woosh", "cms", "engine"].includes(manifest.tier)) {
    errors.push("Invalid `tier` (must be engine, vanilla, woosh, or cms).");
  }
  if (!manifest.entry || typeof manifest.entry !== "string") errors.push("Missing string `entry`.");
  if (!manifest.readme || typeof manifest.readme !== "string") errors.push("Missing string `readme`.");
  if (!manifest.test || typeof manifest.test !== "string") errors.push("Missing string `test`.");
  if (!manifest.description || typeof manifest.description !== "string") {
    errors.push("Missing string `description`.");
  }
  if (!Array.isArray(manifest.dependencies)) errors.push("`dependencies` must be an array.");
  if (!Array.isArray(manifest.events)) errors.push("`events` must be an array.");
  if (typeof manifest.toggleable !== "boolean") errors.push("`toggleable` must be a boolean.");
  return { ok: errors.length === 0, errors };
}
