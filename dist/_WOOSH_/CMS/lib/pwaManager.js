/**
 * @file pwaManager.js
 * @module woosh/cms/lib/pwaManager
 * @description Dynamic Editor PWA manager for WOOSH CMS.
 *
 * Injects an ephemeral Blob Web App Manifest (`start_url: "/?woosh_editor=1"`,
 * `scope: "/"`) and PWA meta tags marked with `data-woosh-artifact="true"` across
 * edited pages and CMS config panels so published HTML stays clean while Edit Mode
 * sessions can be installed as an offline-capable Editor PWA.
 *
 * @license AGPL-3.0-only
 */

import { getSystemRootPrefix, isExternalModuleOrigin } from "../../lib/siteConfigStore.js";
import { syncServiceWorkerWithPrefs, warmEditorShellSw } from "../../lib/persistStore.js";

export const PWA_STATE_EVENT = "woosh:pwa-state";
export const NETWORK_STATUS_EVENT = "woosh:network-status";

let _deferredPrompt = null;
let _manifestBlobUrl = null;
let _initialized = false;
let _guideModalEl = null;

function resolveOrigin() {
  if (typeof window === "undefined" || !window.location?.origin) return "";
  return window.location.origin === "null" ? "" : window.location.origin;
}

export function isRunningStandalone() {
  if (typeof window === "undefined") return false;
  try {
    if (window.navigator?.standalone === true) return true;
    if (typeof window.matchMedia === "function") {
      return (
        window.matchMedia("(display-mode: standalone)").matches ||
        window.matchMedia("(display-mode: minimal-ui)").matches
      );
    }
  } catch {}
  return false;
}

export function isIosSafari() {
  if (typeof navigator === "undefined") return false;
  const ua = String(navigator.userAgent || "");
  const isAppleTouch =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && Number(navigator.maxTouchPoints) > 1);
  return Boolean(isAppleTouch && !/CriOS|FxiOS|EdgiOS/i.test(ua));
}

export function buildEditorManifestObject({
  origin = resolveOrigin(),
  systemRoot = getSystemRootPrefix(null, import.meta.url),
} = {}) {
  const cleanOrigin = String(origin || "").replace(/\/+$/, "");
  const cleanRoot = String(systemRoot || "/_WOOSH_").replace(/\/+$/, "");
  const isAbsRoot = /^https?:\/\//i.test(cleanRoot);
  const basePrefix = isAbsRoot ? cleanRoot : (cleanOrigin ? `${cleanOrigin}${cleanRoot}` : cleanRoot);
  const startUrl = cleanOrigin ? `${cleanOrigin}/?woosh_editor=1` : "/?woosh_editor=1";
  const scopeUrl = cleanOrigin ? `${cleanOrigin}/` : "/";
  return {
    id: startUrl,
    name: "WOOSH CMS Editor",
    short_name: "WOOSH Edit",
    description:
      "Offline-capable visual block editor, OPFS staging studio, and multi-target publisher for WOOSH CMS.",
    start_url: startUrl,
    scope: scopeUrl,
    display: "standalone",
    orientation: "any",
    theme_color: "#1b7a43",
    background_color: "#f4f8f5",
    categories: ["productivity", "developer", "utilities"],
    icons: [
      {
        src: `${basePrefix}/CMS/icons/pwa-192x192.png`,
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `${basePrefix}/CMS/icons/pwa-512x512.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `${basePrefix}/CMS/icons/pwa-maskable-512x512.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

export function getEditorShellUrls(systemRoot = getSystemRootPrefix(null, import.meta.url)) {
  const r = String(systemRoot || "/_WOOSH_").replace(/\/+$/, "");
  const urls = [
    "/",
    "/?woosh_editor=1",
    "/index.html",
    "/sitemap.html",
    `${r}/woosh.js`,
    `${r}/engine/WooshBaseEngine.js`,
    `${r}/engine/pluginManager.js`,
    `${r}/lib/dirStore.js`,
    `${r}/lib/engine.js`,
    `${r}/lib/fileIO.js`,
    `${r}/lib/i18n.js`,
    `${r}/lib/idbStore.js`,
    `${r}/lib/net.js`,
    `${r}/lib/nsstore.js`,
    `${r}/lib/persistStore.js`,
    `${r}/lib/siteConfigStore.js`,
    `${r}/lib/sitemap-generator.js`,
    `${r}/lib/swGenerator.js`,
    `${r}/plugins/register.js`,
    `${r}/plugins/vanilla/copyable-field/CopyableField.js`,
    `${r}/plugins/vanilla/double-tap/DoubleTap.js`,
    `${r}/plugins/vanilla/fb-autopost/FbAutoPost.js`,
    `${r}/plugins/vanilla/flash-msg/FlashMsg.js`,
    `${r}/plugins/vanilla/i18n-provider/I18nProvider.js`,
    `${r}/plugins/vanilla/jsonld-breadcrumbs/JsonLdBreadcrumbs.js`,
    `${r}/plugins/vanilla/page-title/PageTitle.js`,
    `${r}/plugins/vanilla/paypal-button/PayPalButton.js`,
    `${r}/plugins/vanilla/seo-auditor/SeoAuditor.js`,
    `${r}/plugins/vanilla/site-menu/SiteMenu.js`,
    `${r}/plugins/vanilla/slide-show/SlideShow.js`,
    `${r}/plugins/vanilla/social-share-buttons/SocialShareButtons.js`,
    `${r}/plugins/vanilla/stripe-button/StripeButton.js`,
    `${r}/plugins/vanilla/svg-icon/SvgIcon.js`,
    `${r}/plugins/vanilla/theme-switcher/ThemeSwitcher.js`,
    `${r}/plugins/woosh/flash-msg-adapter/FlashMsgAdapter.js`,
    `${r}/plugins/woosh/include-html/IncludeHtml.js`,
    `${r}/plugins/woosh/indexer/Indexer.js`,
    `${r}/plugins/woosh/meta-fallbacks/MetaFallbacks.js`,
    `${r}/plugins/woosh/page-mesh-search/PageMeshSearch.js`,
    `${r}/plugins/woosh/peer-page-indexer/PeerPageIndexer.js`,
    `${r}/plugins/woosh/seo-auditor-adapter/SeoAuditorAdapter.js`,
    `${r}/CMS/cms.js`,
    `${r}/CMS/config.html`,
    `${r}/CMS/advanced-config.html`,
    `${r}/CMS/profile-manager.html`,
    `${r}/CMS/config.css`,
    `${r}/CMS/fs-publish.html`,
    `${r}/CMS/cf-worker.html`,
    `${r}/CMS/git-worker.html`,
    `${r}/CMS/engine/WooshEngine.js`,
    `${r}/CMS/engine/PluginManagerPanel.js`,
    `${r}/CMS/engine/WooshComponent.css`,
    `${r}/CMS/lib/assetUploaderCore.js`,
    `${r}/CMS/lib/blockEditorCore.js`,
    `${r}/CMS/lib/breadcrumbJsonLd.js`,
    `${r}/CMS/lib/cfWorkerAuth.js`,
    `${r}/CMS/lib/cfWorkerClient.js`,
    `${r}/CMS/lib/cmsI18n.js`,
    `${r}/CMS/lib/cmsTheme.js`,
    `${r}/CMS/lib/gitWorkerClient.js`,
    `${r}/CMS/lib/headEditorCore.js`,
    `${r}/CMS/lib/historyStorage.js`,
    `${r}/CMS/lib/markdown.js`,
    `${r}/CMS/lib/oocleanup.js`,
    `${r}/CMS/lib/pageCreatorCore.js`,
    `${r}/CMS/lib/pwaManager.js`,
    `${r}/CMS/lib/serializer.js`,
    `${r}/CMS/lib/siteScanner.js`,
    `${r}/CMS/lib/socialPostCore.js`,
    `${r}/CMS/lib/sourceStudioCore.js`,
    `${r}/CMS/lib/staticExporter.js`,
    `${r}/CMS/lib/storageExplorer.js`,
    `${r}/CMS/lib/syncMetadata.js`,
    `${r}/CMS/plugins/ai-panel/AiPanelPlugin.js`,
    `${r}/CMS/plugins/asset-uploader/AssetUploaderPlugin.js`,
    `${r}/CMS/plugins/base-url-editor/BaseUrlEditor.js`,
    `${r}/CMS/plugins/block-editor/BlockEditor.js`,
    `${r}/CMS/plugins/cf-publisher/CfPublisherPlugin.js`,
    `${r}/CMS/plugins/form-editor/FormEditor.js`,
    `${r}/CMS/plugins/git-persister/GitPersisterPlugin.js`,
    `${r}/CMS/plugins/head-editor/HeadEditor.js`,
    `${r}/CMS/plugins/meta-plugin/MetaPlugin.js`,
    `${r}/CMS/plugins/page-actions/PageActionsPlugin.js`,
    `${r}/CMS/plugins/sitemap-editor/SitemapEditor.js`,
    `${r}/CMS/plugins/source-studio/SourceStudio.js`,
    `${r}/CMS/plugins/sri-generator/SriGeneratorPlugin.js`,
    `${r}/CMS/icons/pwa-192x192.png`,
    `${r}/CMS/icons/pwa-512x512.png`,
    `${r}/CMS/icons/pwa-maskable-512x512.png`,
    `${r}/CMS/icons/apple-touch-icon.png`,
    `${r}/fonts/fonts.css`,
    `${r}/fonts/IosevkaCustom-Regular.woff2`,
    `${r}/fonts/IosevkaCustom-Bold.woff2`,
  ];
  if (typeof window !== "undefined" && window.location?.pathname) {
    urls.push(window.location.pathname);
  }
  return Array.from(new Set(urls));
}

export function getPwaState() {
  const standalone = isRunningStandalone();
  const ios = isIosSafari();
  const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
  const canInstallPrompt = Boolean(_deferredPrompt) && !standalone;
  let installMode = "manual";
  if (standalone) installMode = "standalone";
  else if (canInstallPrompt) installMode = "prompt";
  else if (ios) installMode = "ios";

  return {
    canInstallPrompt,
    isInstalledStandalone: standalone,
    isIos: ios,
    isOnline,
    hasManifest:
      typeof document !== "undefined" &&
      Boolean(document.querySelector('link[rel="manifest"]')),
    installMode,
  };
}

function broadcastPwaState() {
  if (typeof document === "undefined" || typeof CustomEvent !== "function") return;
  document.dispatchEvent(
    new CustomEvent(PWA_STATE_EVENT, {
      bubbles: true,
      composed: true,
      detail: getPwaState(),
    })
  );
}

export function injectEditorManifestAndMeta() {
  if (typeof document === "undefined" || !document.head) return null;
  const sysRoot = getSystemRootPrefix(null, import.meta.url);
  const manifestObj = buildEditorManifestObject({ systemRoot: sysRoot });

  let manifestLink = document.head.querySelector('link[rel="manifest"][data-woosh-editor-pwa]');
  if (!_manifestBlobUrl && typeof Blob !== "undefined" && typeof URL?.createObjectURL === "function") {
    const blob = new Blob([JSON.stringify(manifestObj, null, 2)], {
      type: "application/manifest+json",
    });
    _manifestBlobUrl = URL.createObjectURL(blob);
  }

  if (!manifestLink && _manifestBlobUrl) {
    manifestLink = document.createElement("link");
    manifestLink.rel = "manifest";
    manifestLink.setAttribute("data-woosh-artifact", "true");
    manifestLink.setAttribute("data-woosh-editor-pwa", "true");
    manifestLink.href = _manifestBlobUrl;
    document.head.appendChild(manifestLink);
  }

  const ensureHeadTag = (selector, createFn) => {
    if (!document.head.querySelector(selector)) {
      const el = createFn();
      el.setAttribute("data-woosh-artifact", "true");
      el.setAttribute("data-woosh-editor-pwa", "true");
      document.head.appendChild(el);
    }
  };

  ensureHeadTag('link[rel="apple-touch-icon"]', () => {
    const link = document.createElement("link");
    link.rel = "apple-touch-icon";
    link.href = `${sysRoot}/CMS/icons/apple-touch-icon.png`;
    return link;
  });

  ensureHeadTag('meta[name="theme-color"]', () => {
    const m = document.createElement("meta");
    m.name = "theme-color";
    m.content = "#1b7a43";
    return m;
  });

  ensureHeadTag('meta[name="mobile-web-app-capable"]', () => {
    const m = document.createElement("meta");
    m.name = "mobile-web-app-capable";
    m.content = "yes";
    return m;
  });

  if (isIosSafari()) {
    ensureHeadTag('meta[name="apple-mobile-web-app-capable"]', () => {
      const m = document.createElement("meta");
      m.name = "apple-mobile-web-app-capable";
      m.content = "yes";
      return m;
    });
  }

  ensureHeadTag('meta[name="apple-mobile-web-app-title"]', () => {
    const m = document.createElement("meta");
    m.name = "apple-mobile-web-app-title";
    m.content = "WOOSH Edit";
    return m;
  });

  return manifestObj;
}

export function showInstallGuideSheet() {
  if (typeof document === "undefined" || !document.body) return;
  if (_guideModalEl && _guideModalEl.isConnected) {
    _guideModalEl.style.display = "flex";
    return;
  }

  const isIos = isIosSafari();
  const overlay = document.createElement("div");
  overlay.setAttribute("data-woosh-artifact", "true");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:2147483640;background:rgba(15,23,42,0.52);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;";

  const card = document.createElement("div");
  card.style.cssText =
    "background:#fff;color:#111827;max-width:420px;width:100%;border-radius:12px;border:1px solid #d1d5db;box-shadow:0 20px 45px rgba(0,0,0,0.22);padding:20px;line-height:1.5;";

  const title = isIos ? "Install WOOSH Editor on iOS / iPadOS" : "Install WOOSH CMS Editor App";
  const bodySteps = isIos
    ? `<ol style="margin:10px 0 0 18px;padding:0;font-size:14px;color:#374151;">
        <li style="margin-bottom:6px;">Tap Safari's <strong>Share</strong> button in the browser bar.</li>
        <li style="margin-bottom:6px;">Scroll down and tap <strong>Add to Home Screen</strong>.</li>
        <li>Launch <strong>WOOSH Edit</strong> anytime to stage edits in OPFS offline.</li>
      </ol>`
    : `<p style="margin:10px 0 0;font-size:14px;color:#374151;">
        Use your browser's address bar <strong>Install App</strong> icon (or menu &rarr; <em>Install WOOSH CMS Editor</em>) to install the standalone offline editor window.
      </p>`;

  card.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <strong style="font-size:16px;color:#14532d;">${title}</strong>
      <button type="button" id="woosh-pwa-close" aria-label="Close" style="border:1px solid #d1d5db;background:#f9fafb;color:#374151;border-radius:6px;padding:4px 10px;cursor:pointer;font-weight:600;">✕</button>
    </div>
    ${bodySteps}
    <div style="margin-top:16px;display:flex;justify-content:flex-end;">
      <button type="button" id="woosh-pwa-ok" style="border:none;background:#1b7a43;color:#fff;border-radius:8px;padding:8px 16px;cursor:pointer;font-weight:600;font-size:14px;">Got it</button>
    </div>
  `;

  const close = () => {
    overlay.style.display = "none";
  };
  card.querySelector("#woosh-pwa-close").addEventListener("click", close);
  card.querySelector("#woosh-pwa-ok").addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  overlay.appendChild(card);
  document.body.appendChild(overlay);
  _guideModalEl = overlay;
}

export async function warmEditorOfflineShell() {
  try {
    await syncServiceWorkerWithPrefs({ editModeActive: true });
    return await warmEditorShellSw(getEditorShellUrls());
  } catch (err) {
    return { ok: false, error: err?.message || "Failed to cache editor shell" };
  }
}

export async function promptEditorInstall() {
  if (isRunningStandalone()) {
    return { outcome: "already-installed" };
  }
  await warmEditorOfflineShell().catch(() => {});

  if (_deferredPrompt && typeof _deferredPrompt.prompt === "function") {
    try {
      await _deferredPrompt.prompt();
      const choice = await _deferredPrompt.userChoice;
      if (choice?.outcome === "accepted") {
        _deferredPrompt = null;
      }
      broadcastPwaState();
      return { outcome: choice?.outcome || "dismissed" };
    } catch {
      showInstallGuideSheet();
      return { outcome: "guide-shown" };
    }
  }

  showInstallGuideSheet();
  return { outcome: isIosSafari() ? "ios-guide" : "guide-shown" };
}

export async function initEditorPwa({ warmShell = true } = {}) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return getPwaState();
  }

  injectEditorManifestAndMeta();

  if (!_initialized) {
    _initialized = true;

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      _deferredPrompt = e;
      broadcastPwaState();
    });

    window.addEventListener("appinstalled", () => {
      _deferredPrompt = null;
      broadcastPwaState();
    });

    const onNetChange = () => {
      if (typeof CustomEvent === "function") {
        document.dispatchEvent(
          new CustomEvent(NETWORK_STATUS_EVENT, {
            bubbles: true,
            composed: true,
            detail: { isOnline: navigator.onLine !== false },
          })
        );
      }
      broadcastPwaState();
    };
    window.addEventListener("online", onNetChange);
    window.addEventListener("offline", onNetChange);

    try {
      const mql = window.matchMedia("(display-mode: standalone)");
      if (typeof mql?.addEventListener === "function") {
        mql.addEventListener("change", broadcastPwaState);
      }
    } catch {}
  }

  const isCrossOriginCms =
    typeof import.meta?.url === "string" &&
    isExternalModuleOrigin(import.meta.url, window.location);

  if (warmShell && !isCrossOriginCms && navigator.onLine !== false) {
    warmEditorOfflineShell().catch(() => {});
  }

  broadcastPwaState();
  return getPwaState();
}
