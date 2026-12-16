/**
 * @file CfPublisherPlugin.js
 * @module woosh/cms/plugins/CfPublisherPlugin
 * @description CMS Web Component plugin (`<woosh-cf-publisher>`) implementing:
 * 1. The Unified Pre-Publish Checklist & Target Orchestrator modal (`woosh:open-publish`).
 * 2. Automatic single-page push to Cloudflare Worker / VPS during `woosh:persist-commit`
 *    when `cfPrefs.useAsDefaultSave` is enabled.
 * 3. Single-page override, auto-tiered static/KV asset upload, naive version backups/restore,
 *    and `wget -i` URL list export.
 *
 * Discovers external batch publish plugins (such as `<woosh-git-persister>`) dynamically via
 * `woosh:query-publish-targets` and dispatches `woosh:publish-batch-target`.
 *
 * @customElement woosh-cf-publisher
 * @listens woosh:open-publish
 * @listens woosh:persist-commit
 * @listens woosh:close-overlays
 * @fires woosh:query-publish-targets
 * @fires woosh:publish-batch-target
 * @fires woosh:promote-draft
 * @fires woosh:request-clean-html
 * @fires woosh:content-clean
 * @fires woosh:pending-updated
 * @fires woosh:flash
 * @license AGPL-3.0-only
 */

import { downloadAsBlob, publishStagedToFsDir } from "../../../lib/fileIO.js";
import { getStoredDirHandle, verifyDirPermission } from "../../../lib/dirStore.js";
import {
  getPendingChanges,
  readPendingFileBinary,
  recordPendingChange,
  saveLocalPayload,
  normalizeSiteRelativePath,
  loadPersistPrefs,
  guessContentTypeForPath,
  listStagedChangesWithMeta,
  getStagedDiffForPath,
  discardStagedFile,
  discardAllStagedFiles,
  settlePublishedFiles,
} from "../../../lib/persistStore.js";
import { loadGitWorkerPrefs } from "../../lib/gitWorkerClient.js";
import {
  loadCfWorkerPrefs,
  getStoredKeypairInfo,
  ensureUnlockedKeypair,
} from "../../lib/cfWorkerAuth.js";
import {
  publishToCfWorker,
  exportCfWorkerUrls,
  listCfWorkerVersions,
  restoreCfWorkerVersion,
} from "../../lib/cfWorkerClient.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
} from "../../../engine/WooshBaseEngine.js";
import { cmt, onCmsLocaleChange, applyCmsTranslationsToRoot } from "../../lib/cmsI18n.js";
import { attachCmsThemeSync, syncCmsThemeNow } from "../../lib/cmsTheme.js";
import {
  getSystemRootPrefix,
  getCachedSiteConfig,
  detectEditingOriginContext,
} from "../../../lib/siteConfigStore.js";
import { requestTopPanelOpen, closeTopPanel } from "../../lib/topPanelDock.js";

const SYS_ROOT = getSystemRootPrefix(null, import.meta.url);

/**
 * Unified Publish Modal & Cloudflare Worker Publisher Web Component.
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class CfPublisherPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._discoveredTargets = [];
    this._themeUnsub = null;
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._themeUnsub?.();
    this._themeUnsub = attachCmsThemeSync(this);
    this._bindEvents();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
    this._themeUnsub?.();
    this._themeUnsub = null;
  }

  _id(id) {
    return this.shadowRoot.getElementById(id);
  }

  async _isCurrentDraft() {
    const metaStatus = document.head.querySelector('meta[name="woosh-status"]');
    return metaStatus ? metaStatus.getAttribute("content") === "draft" : false;
  }

  async _requestCleanHtml(action = "publish", path = location.pathname) {
    let promise = null;
    emitWooshEvent(WOOSH_EVENTS.REQUEST_CLEAN_HTML, {
      action,
      path,
      setPromise: (p) => {
        promise = p;
      },
    });
    if (!promise) {
      throw new Error("WooshEngine is unavailable for HTML serialization.");
    }
    const res = await promise;
    return res.html;
  }

  render() {
    const cssUrl = new URL("../../engine/WooshComponent.css", import.meta.url).href;
    this.shadowRoot.innerHTML = `
      <style>
        @import '${cssUrl}';
        [hidden] {
          display: none !important;
        }
      </style>

      <!-- PUBLISH / CF WORKER & PLUGGABLE TARGETS MODAL -->
      <div id="woosh-cfworker-overlay" hidden>
        <div id="woosh-cfworker-modal">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.65rem;">
            <h2 style="margin: 0;"><svg-icon src="${SYS_ROOT}/ionicons/svg/cloud-upload.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.title">Publish &amp; Sync Site</span></h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-cfw-close-btn" data-cms-i18n-title="common.close" data-cms-i18n-aria-label="common.close" title="Close" aria-label="Close" style="min-height: 26px; min-width: 26px; padding: 2px 7px; font-size: 12px; border-radius: 6px;">✕</button>
          </div>
          <div style="max-height: 70vh; overflow-y: auto; overscroll-behavior: contain; padding-right: 4px;">
            <div id="woosh-cfw-draft-banner" class="woosh-cfw-draft-banner" hidden>
              <span data-cms-i18n-html="publish.draftBannerHtml">📝 <strong>Draft Page:</strong> Promote this draft to published (updates parent index &amp; sitemaps) before pushing live.</span>
              <button type="button" class="woosh-btn woosh-publish-btn" id="woosh-cfw-promote-draft-btn" style="min-height: 26px; padding: 3px 10px; font-size: 0.78rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.promoteBtn">Promote Draft &amp; Persist Dependents</span>
              </button>
            </div>

            <div id="woosh-cfw-config-summary" style="font-size: 0.8rem; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 10px; background: var(--background-main);"></div>

            <!-- Pre-Publish Batch Checklist -->
            <div class="woosh-form-group" id="woosh-cfw-pending-section">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-bottom: 6px;">
                <label style="margin: 0;"><span data-cms-i18n="publish.pendingHeading">Pending Edits Since Last Publication</span> (<span id="woosh-cfw-pending-count">0</span>)</label>
                <div style="display: flex; gap: 5px; flex-wrap: wrap;">
                  <button type="button" class="woosh-btn" id="woosh-cfw-select-all" data-cms-i18n="publish.selectAll" style="min-height: 24px; padding: 2px 8px; font-size: 0.74rem;">Select All</button>
                  <button type="button" class="woosh-btn" id="woosh-cfw-select-none" data-cms-i18n="publish.selectNone" style="min-height: 24px; padding: 2px 8px; font-size: 0.74rem;">Select None</button>
                  <button type="button" class="woosh-btn" id="woosh-cfw-stage-current" data-cms-i18n="publish.stageCurrent" style="min-height: 24px; padding: 2px 8px; font-size: 0.74rem;">Stage Current Page</button>
                  <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-cfw-clear-pending" data-cms-i18n="publish.discardAllBtn" style="min-height: 24px; padding: 2px 8px; font-size: 0.74rem;">Discard All</button>
                </div>
              </div>
              <div id="woosh-clear-pending-overlay" class="woosh-cfw-draft-banner" hidden style="flex-direction:column;align-items:stretch;gap:8px;border-color:var(--danger);background:rgba(185,28,28,0.08);margin-bottom:8px;">
                <div style="font-weight:700;color:var(--danger);" data-cms-i18n="publish.discardAllTitle">Discard All Staged Edits?</div>
                <div style="font-size:0.8rem;line-height:1.4;color:var(--text-main);" data-cms-i18n="publish.discardAllDesc">Discard every staged OPFS edit, uploaded asset, and deletion tombstone so preview reverts cleanly to the live server?</div>
                <div style="display:flex;gap:8px;justify-content:flex-end;">
                  <button type="button" class="woosh-btn" id="woosh-clear-cancel" data-cms-i18n="common.cancel">Cancel</button>
                  <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-clear-confirm" data-cms-i18n="publish.discardAllBtn">Discard All</button>
                </div>
              </div>
              <div id="woosh-cfw-pending-list" class="woosh-cfw-checklist"></div>

              <div id="woosh-pub-no-targets-notice" hidden data-cms-i18n="publish.noTargetsNotice" style="font-size: 0.78rem; padding: 7px 10px; border: 1px dashed var(--border); border-radius: 8px; margin-bottom: 8px; background: var(--background-main); color: var(--text-alt);">
                No publish targets are currently active. Connect a Master Directory (FS API) or enable CF Worker / Git Repo below to publish staged OPFS edits.
              </div>

              <div id="woosh-pub-targets-row" style="display: flex; gap: 12px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; padding: 6px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--background-main);">
                <label class="woosh-checkbox-label" id="woosh-pub-target-fs-wrap" style="font-size: 0.8rem;">
                  <input type="checkbox" id="woosh-pub-target-fs">
                  <span data-cms-i18n="publish.targetFs">Local Folder (FS API)</span>
                </label>
                <label class="woosh-checkbox-label" id="woosh-pub-target-cf-wrap" style="font-size: 0.8rem;">
                  <input type="checkbox" id="woosh-pub-target-cf">
                  <span data-cms-i18n="publish.targetCf">CF Worker</span>
                </label>
                <label class="woosh-checkbox-label" id="woosh-pub-target-git-wrap" style="font-size: 0.8rem;">
                  <input type="checkbox" id="woosh-pub-target-git">
                  <span data-cms-i18n="publish.targetGit">Git Repo (1 atomic commit)</span>
                </label>
              </div>

              <div id="woosh-pub-git-msg-wrap" class="woosh-form-group" style="display: none; margin-bottom: 8px;">
                <label for="woosh-pub-git-message" data-cms-i18n="publish.gitMsgLabel" style="font-size: 0.78rem;">Git Commit Message (optional)</label>
                <input type="text" id="woosh-pub-git-message" data-cms-i18n-placeholder="publish.gitMsgPlaceholder" placeholder="WOOSH CMS batch publish" />
              </div>

              <div id="woosh-cfw-publish-selected-wrap" style="display: flex; justify-content: flex-end;">
                <button type="button" class="woosh-btn woosh-publish-btn" id="woosh-cfw-publish-selected">
                  <svg-icon src="${SYS_ROOT}/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span id="woosh-cfw-publish-selected-label" data-cms-i18n="publish.publishSelectedDefault">Publish Selected</span>
                </button>
              </div>
            </div>

            <div id="woosh-cfw-result" style="display: none; font-size: 0.8rem; padding: 8px 10px; border: 1px solid var(--success); border-radius: 8px; margin-bottom: 10px; background: rgba(4, 120, 87, 0.08);"></div>

            <details class="woosh-meta-section" id="woosh-cfw-override-details" style="margin-bottom: 10px;">
              <summary data-cms-i18n="publish.overrideSummary">Single File Override &amp; Asset Upload (CF Worker)</summary>
              <div class="woosh-meta-section-body">
                <div class="woosh-form-group">
                  <label for="woosh-cfw-page-path" data-cms-i18n="publish.currentPagePathLabel">Current Page Target Path</label>
                  <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                    <input type="text" id="woosh-cfw-page-path" style="flex: 1 1 220px;" placeholder="index.html">
                    <button type="button" class="woosh-btn woosh-save-btn" id="woosh-cfw-publish-page">
                      <svg-icon src="${SYS_ROOT}/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.publishSingleBtn">Publish Current Page Only</span>
                    </button>
                  </div>
                </div>

                <div class="woosh-form-group" style="margin-bottom: 0;">
                  <label for="woosh-cfw-asset-file" data-cms-i18n="publish.uploadAssetLabel">Upload Static or Big Asset (Auto-routed by Size)</label>
                  <div style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center;">
                    <input type="text" id="woosh-cfw-asset-path" style="flex: 1 1 180px;" placeholder="assets/hero.png">
                    <input type="file" id="woosh-cfw-asset-file" style="flex: 1 1 180px; font-size: 0.8rem;">
                    <button type="button" class="woosh-btn" id="woosh-cfw-upload-asset" data-cms-i18n="publish.uploadAssetBtn" style="min-height: 26px; padding: 3px 10px;">Upload Asset</button>
                  </div>
                </div>
              </div>
            </details>

            <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px;">
              <button type="button" class="woosh-btn" id="woosh-cfw-load-versions" style="min-height: 26px; padding: 3px 10px; font-size: 0.78rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/time.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.listBackups">List Backups</span>
              </button>
              <button type="button" class="woosh-btn" id="woosh-cfw-export-urls" style="min-height: 26px; padding: 3px 10px; font-size: 0.78rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/download.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.exportUrls">Export wget -i URLs</span>
              </button>
              <a href="${SYS_ROOT}/CMS/fs-publish.html" class="woosh-btn" style="text-decoration: none; min-height: 26px; padding: 3px 10px; font-size: 0.78rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/folder-open.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.fsPrefs">Local Folder Prefs</span>
              </a>
              <a href="${SYS_ROOT}/CMS/cf-worker.html" class="woosh-btn" style="text-decoration: none; min-height: 26px; padding: 3px 10px; font-size: 0.78rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/settings.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.keysCfPrefs">Keys &amp; CF Prefs</span>
              </a>
              <a href="${SYS_ROOT}/CMS/git-worker.html" class="woosh-btn" style="text-decoration: none; min-height: 26px; padding: 3px 10px; font-size: 0.78rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/git-branch.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.gitRepoPrefs">Git Repo Prefs</span>
              </a>
            </div>

            <div id="woosh-cfw-versions-list" style="font-size: 0.78rem;"></div>
          </div>
        </div>
      </div>
    `;
    applyCmsTranslationsToRoot(this.shadowRoot);
    syncCmsThemeNow(this);
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    const id = (i) => this._id(i);
    const cfOverlay = id("woosh-cfworker-overlay");
    const cfModal = id("woosh-cfworker-modal");
    const clearOverlay = id("woosh-clear-pending-overlay");

    if (cfModal) {
      cfModal.addEventListener("mousedown", (e) => e.stopPropagation());
      cfModal.addEventListener("click", (e) => e.stopPropagation());
    }

    const queryExternalTargets = () => {
      const targets = [];
      emitWooshEvent(WOOSH_EVENTS.QUERY_PUBLISH_TARGETS, { targets });
      this._discoveredTargets = targets;
      return targets;
    };

    let _activeDirHandle = null;

    const renderSummary = async () => {
      const prefs = loadCfWorkerPrefs();
      const persistPrefs = loadPersistPrefs();
      const kpInfo = getStoredKeypairInfo();
      const externalTargets = queryExternalTargets();
      const gitDesc = externalTargets.find((t) => t.id === "git");
      const cfEnabled = Boolean(prefs.enabled);
      const gitEnabled = Boolean(gitDesc?.enabled);

      _activeDirHandle = null;
      try {
        const h = await getStoredDirHandle();
        if (h && (await verifyDirPermission(h, false))) {
          _activeDirHandle = h;
        }
      } catch {}

      const fsReady = Boolean(_activeDirHandle);
      const anyTargetAvailable = fsReady || cfEnabled || gitEnabled;

      const summaryEl = id("woosh-cfw-config-summary");
      if (summaryEl) {
        summaryEl.textContent = "";

        const fsLine = document.createElement("div");
        fsLine.textContent = fsReady
          ? `Local Folder (FS API): Connected (${_activeDirHandle.name})`
          : "Local Folder (FS API): Not connected (configure in Local Folder Prefs)";
        summaryEl.appendChild(fsLine);

        if (cfEnabled) {
          const line1 = document.createElement("div");
          line1.textContent = prefs.endpoint
            ? cmt("publish.summaryCfUrl", { endpoint: prefs.endpoint })
            : cmt("publish.summaryCfMissing");
          summaryEl.appendChild(line1);
        }

        if (gitEnabled && gitDesc) {
          const line2 = document.createElement("div");
          line2.textContent = gitDesc.summaryLine;
          summaryEl.appendChild(line2);
        }

        if (cfEnabled || gitEnabled) {
          const line3 = document.createElement("div");
          if (!kpInfo) {
            line3.textContent = cmt("publish.summaryKeyMissing");
          } else if (kpInfo.encrypted && !kpInfo.unlocked) {
            line3.textContent = cmt("publish.summaryKeyLocked", { keyId: kpInfo.keyId });
          } else {
            line3.textContent = cmt("publish.summaryKeyReady", { keyId: kpInfo.keyId });
          }
          summaryEl.appendChild(line3);
        }

        const originCtx = detectEditingOriginContext(getCachedSiteConfig());
        const line5 = document.createElement("div");
        line5.style.marginTop = "4px";
        if (originCtx.isLocalDev) {
          const targetDesc = originCtx.configuredBaseUrl || originCtx.configuredDomain || "unset";
          line5.textContent = `Origin Context: Local Dev (${originCtx.currentOrigin || window.location.host}) → live target: ${targetDesc}`;
        } else if (originCtx.isOwnAddress) {
          line5.textContent = `Origin Context: Own Live Address (${originCtx.currentOrigin}) — publishing directly to selected live targets.`;
        }
        if (line5.textContent) {
          summaryEl.appendChild(line5);
        }
      }

      const targetsRow = id("woosh-pub-targets-row");
      const noTargetsNotice = id("woosh-pub-no-targets-notice");
      const fsWrap = id("woosh-pub-target-fs-wrap");
      const cfWrap = id("woosh-pub-target-cf-wrap");
      const gitWrap = id("woosh-pub-target-git-wrap");
      const fsCb = id("woosh-pub-target-fs");
      const cfCb = id("woosh-pub-target-cf");
      const gitCb = id("woosh-pub-target-git");
      const msgWrap = id("woosh-pub-git-msg-wrap");
      const publishBtnWrap = id("woosh-cfw-publish-selected-wrap");
      const overrideDetails = id("woosh-cfw-override-details");
      const loadVersionsBtn = id("woosh-cfw-load-versions");
      const exportUrlsBtn = id("woosh-cfw-export-urls");

      if (targetsRow) targetsRow.hidden = !anyTargetAvailable;
      if (noTargetsNotice) noTargetsNotice.hidden = anyTargetAvailable;
      if (publishBtnWrap) publishBtnWrap.hidden = !anyTargetAvailable;
      if (fsWrap) fsWrap.hidden = !fsReady && !persistPrefs.useFsApi;
      if (cfWrap) cfWrap.hidden = !cfEnabled;
      if (gitWrap) gitWrap.hidden = !gitEnabled;
      if (overrideDetails) overrideDetails.hidden = !cfEnabled;
      if (loadVersionsBtn) loadVersionsBtn.hidden = !cfEnabled;
      if (exportUrlsBtn) exportUrlsBtn.hidden = !cfEnabled;

      if (fsCb) {
        fsCb.disabled = !fsReady;
        fsCb.checked = fsReady;
      }
      if (cfCb) {
        const cfReady = Boolean(cfEnabled && prefs.endpoint);
        cfCb.disabled = !cfReady;
        cfCb.checked = cfReady;
      }
      if (gitCb) {
        const gitReady = Boolean(gitEnabled && gitDesc?.ready);
        gitCb.disabled = !gitReady;
        gitCb.checked = gitReady;
      }
      if (msgWrap) {
        msgWrap.style.display = gitEnabled && gitCb?.checked ? "block" : "none";
      }
    };

    const updatePublishSelectedLabel = () => {
      const btn = id("woosh-cfw-publish-selected");
      const btnLabel = id("woosh-cfw-publish-selected-label");
      const listEl = id("woosh-cfw-pending-list");
      const fsCb = id("woosh-pub-target-fs");
      const cfCb = id("woosh-pub-target-cf");
      const gitCb = id("woosh-pub-target-git");
      const msgWrap = id("woosh-pub-git-msg-wrap");
      if (!btn || !listEl) return;

      const checkedCount = listEl.querySelectorAll(".woosh-cfw-item-check:checked").length;
      const useFs = Boolean(!id("woosh-pub-target-fs-wrap")?.hidden && fsCb?.checked);
      const useCf = Boolean(!id("woosh-pub-target-cf-wrap")?.hidden && cfCb?.checked);
      const useGit = Boolean(!id("woosh-pub-target-git-wrap")?.hidden && gitCb?.checked);
      if (msgWrap) {
        msgWrap.style.display = useGit ? "block" : "none";
      }
      const targetNames = [];
      if (useFs) targetNames.push("FS API");
      if (useCf) targetNames.push("CF Worker");
      if (useGit) targetNames.push("Git");

      btn.disabled = checkedCount === 0 || targetNames.length === 0;
      const labelTarget = btnLabel || btn;
      if (targetNames.length === 0) {
        labelTarget.textContent = cmt("publish.publishSelectedDefault");
      } else {
        labelTarget.textContent = cmt("publish.publishSelectedMulti", {
          count: checkedCount,
          targets: targetNames.join(" & "),
        });
      }
    };

    id("woosh-pub-target-fs")?.addEventListener("change", updatePublishSelectedLabel);
    id("woosh-pub-target-cf")?.addEventListener("change", updatePublishSelectedLabel);
    id("woosh-pub-target-git")?.addEventListener("change", updatePublishSelectedLabel);

    const renderPendingChecklist = async () => {
      const listEl = id("woosh-cfw-pending-list");
      const countEl = id("woosh-cfw-pending-count");
      if (!listEl) return;

      const pending = await listStagedChangesWithMeta().catch(() => getPendingChanges());
      if (countEl) countEl.textContent = String(pending.length);
      listEl.textContent = "";

      if (pending.length === 0) {
        const empty = document.createElement("div");
        empty.style.cssText = "padding:12px;text-align:center;opacity:0.75;font-size:0.82rem;";
        empty.textContent = cmt("publish.emptyPending");
        listEl.appendChild(empty);
        updatePublishSelectedLabel();
        return;
      }

      const cfPrefs = loadCfWorkerPrefs();
      const defaultThreshold = cfPrefs.sizeThresholdBytes || 1024 * 1024;
      for (const item of pending) {
        const wrap = document.createElement("div");
        wrap.className = "woosh-cfw-item-wrap";

        const row = document.createElement("div");
        row.className = "woosh-cfw-checkrow";

        const label = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "woosh-cfw-item-check";
        cb.dataset.path = item.path;
        cb.checked = true;
        cb.addEventListener("change", updatePublishSelectedLabel);

        const pathSpan = document.createElement("span");
        pathSpan.className = "woosh-cfw-path";
        pathSpan.textContent = item.urlPath || `/${item.path}`;
        pathSpan.title = item.path;

        label.append(cb, pathSpan);

        const statusTag = document.createElement("span");
        statusTag.className = `woosh-status-pill woosh-status-pill--${item.status || "modified"}`;
        statusTag.textContent = cmt(`publish.status.${item.status || "modified"}`);

        const tierTag = document.createElement("span");
        tierTag.className = "woosh-cfw-size";
        const bytes = Number(item.size || 0);
        const kb = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;
        const predictedTier = bytes > defaultThreshold ? "kv" : "static";
        tierTag.textContent = cfPrefs.enabled && item.status !== "deleted" ? `${kb} · ${predictedTier}` : kb;

        const diffBtn = document.createElement("button");
        diffBtn.type = "button";
        diffBtn.className = "woosh-btn";
        diffBtn.style.cssText = "min-height:24px;padding:2px 8px;font-size:0.72rem;";
        diffBtn.textContent = cmt("publish.diffBtn");

        const discardBtn = document.createElement("button");
        discardBtn.type = "button";
        discardBtn.className = "woosh-btn woosh-delete-btn";
        discardBtn.title = cmt("publish.removeFromPendingTitle", { path: item.path });
        discardBtn.style.cssText = "min-height:24px;padding:2px 8px;font-size:0.72rem;";
        discardBtn.textContent = cmt("publish.discardBtn");

        const diffBox = document.createElement("div");
        diffBox.className = "woosh-diff-box";
        diffBox.setAttribute("hidden", "");

        diffBtn.addEventListener("click", async () => {
          const isHidden = diffBox.hasAttribute("hidden");
          if (!isHidden) {
            diffBox.setAttribute("hidden", "");
            diffBtn.textContent = cmt("publish.diffBtn");
            return;
          }
          diffBtn.textContent = cmt("publish.hideDiffBtn");
          diffBox.removeAttribute("hidden");
          diffBox.textContent = "...";
          const diffData = await getStagedDiffForPath(item.path).catch(() => null);
          diffBox.textContent = "";
          if (!diffData) return;

          if (diffData.status === "deleted") {
            const note = document.createElement("div");
            note.className = "woosh-diff-note";
            note.textContent = cmt("publish.deletedDiffNote");
            diffBox.appendChild(note);
          } else if (diffData.isBinary) {
            const note = document.createElement("div");
            note.className = "woosh-diff-note";
            note.textContent = cmt("publish.binaryDiffNote", {
              contentType: diffData.contentType || "application/octet-stream",
              size: diffData.size || 0,
            });
            diffBox.appendChild(note);
          } else if (Array.isArray(diffData.diff) && diffData.diff.length > 0) {
            for (const line of diffData.diff) {
              const lineEl = document.createElement("span");
              lineEl.className = `woosh-diff-line woosh-diff-line--${line.type}`;
              lineEl.textContent =
                line.type === "add" ? `+ ${line.text}` : line.type === "del" ? `- ${line.text}` : line.text;
              diffBox.appendChild(lineEl);
            }
          } else {
            const note = document.createElement("div");
            note.className = "woosh-diff-note";
            note.textContent = cmt("publish.noTextChanges");
            diffBox.appendChild(note);
          }
        });

        discardBtn.addEventListener("click", async () => {
          await discardStagedFile(item.path);
          await renderPendingChecklist();
          emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
          showResult(cmt("publish.discardSuccess", { path: item.path }));
        });

        row.append(label, statusTag, tierTag, diffBtn, discardBtn);
        wrap.append(row, diffBox);
        listEl.appendChild(wrap);
      }

      updatePublishSelectedLabel();
    };

    const showResult = (text, isErr = false) => {
      const box = id("woosh-cfw-result");
      if (!box) return;
      box.style.display = "block";
      box.style.borderColor = isErr ? "var(--danger)" : "var(--success)";
      box.textContent = text;
    };

    const finalizeHide = () => {
      cfOverlay?.setAttribute("hidden", "");
      cfOverlay?.classList.remove("visible");
      if (clearOverlay) {
        clearOverlay.setAttribute("hidden", "");
      }
    };

    const closeModal = (opts = {}) => {
      const { immediate = false, skipScrollRestore = false, _fromDock = false } = opts || {};
      if (!_fromDock) {
        closeTopPanel("cf-publisher", {
          immediate,
          restoreScroll: skipScrollRestore ? false : true,
          onFinalizeHide: finalizeHide,
        });
      } else {
        finalizeHide();
      }
    };

    const openModal = async () => {
      if (!cfOverlay) return;
      const pagePathEl = id("woosh-cfw-page-path");
      const resultEl = id("woosh-cfw-result");
      const versionsEl = id("woosh-cfw-versions-list");
      const draftBanner = id("woosh-cfw-draft-banner");

      if (pagePathEl) pagePathEl.value = normalizeSiteRelativePath(location.pathname);
      if (resultEl) resultEl.style.display = "none";
      if (versionsEl) versionsEl.textContent = "";
      if (clearOverlay) clearOverlay.setAttribute("hidden", "");

      cfOverlay.removeAttribute("hidden");
      cfOverlay.classList.add("visible");
      requestTopPanelOpen({
        id: "cf-publisher",
        onClose: (opts) => closeModal({ ...(opts || {}), _fromDock: true }),
        onFinalizeHide: finalizeHide,
      });

      const isDraft = await this._isCurrentDraft();
      if (draftBanner) {
        if (isDraft) draftBanner.removeAttribute("hidden");
        else draftBanner.setAttribute("hidden", "");
      }

      await renderSummary();
      await renderPendingChecklist();
    };

    id("woosh-cfw-close-btn")?.addEventListener("click", () => closeModal());

    id("woosh-cfw-promote-draft-btn")?.addEventListener("click", async () => {
      let promoPromise = null;
      emitWooshEvent(WOOSH_EVENTS.PROMOTE_DRAFT, {
        setPromise: (p) => {
          promoPromise = p;
        },
      });
      const promoted = promoPromise ? await promoPromise : false;
      if (promoted) {
        id("woosh-cfw-draft-banner")?.setAttribute("hidden", "");
      }
      await renderPendingChecklist();
    });

    id("woosh-cfw-select-all")?.addEventListener("click", () => {
      id("woosh-cfw-pending-list")?.querySelectorAll(".woosh-cfw-item-check").forEach((cb) => {
        cb.checked = true;
      });
      updatePublishSelectedLabel();
    });

    id("woosh-cfw-select-none")?.addEventListener("click", () => {
      id("woosh-cfw-pending-list")?.querySelectorAll(".woosh-cfw-item-check").forEach((cb) => {
        cb.checked = false;
      });
      updatePublishSelectedLabel();
    });

    id("woosh-cfw-stage-current")?.addEventListener("click", async () => {
      try {
        const pagePathInput = id("woosh-cfw-page-path");
        const targetPath = normalizeSiteRelativePath(pagePathInput?.value?.trim() || location.pathname);
        const html = await this._requestCleanHtml("stage", targetPath);
        await saveLocalPayload(targetPath, html);
        recordPendingChange({ path: targetPath, kind: "page", content: html, targets: ["opfs"] });
        await renderPendingChecklist();
        emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
        showResult(cmt("publish.stagedOk", { path: targetPath }));
      } catch (err) {
        showResult(cmt("publish.stageFailed", { error: err.message }), true);
      }
    });

    const closeClearConfirm = () => {
      if (clearOverlay) {
        clearOverlay.setAttribute("hidden", "");
      }
    };
    id("woosh-cfw-clear-pending")?.addEventListener("click", () => {
      if (clearOverlay) {
        if (clearOverlay.hasAttribute("hidden")) {
          clearOverlay.removeAttribute("hidden");
        } else {
          clearOverlay.setAttribute("hidden", "");
        }
      }
    });
    id("woosh-clear-cancel")?.addEventListener("click", closeClearConfirm);
    id("woosh-clear-confirm")?.addEventListener("click", async () => {
      closeClearConfirm();
      await discardAllStagedFiles();
      await renderPendingChecklist();
      emitWooshEvent(WOOSH_EVENTS.CONTENT_CLEAN, {});
      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
      showResult(cmt("publish.discardAllSuccess"));
    });

    // ── Publish Selected Batch (Local Folder FS API + CF Worker + Git Repo) ──
    id("woosh-cfw-publish-selected")?.addEventListener("click", async () => {
      const checkedPaths = Array.from(
        id("woosh-cfw-pending-list")?.querySelectorAll(".woosh-cfw-item-check:checked") || []
      ).map((cb) => cb.dataset.path);

      if (checkedPaths.length === 0) {
        showResult(cmt("publish.errSelectFile"), true);
        return;
      }

      const useFs = Boolean(!id("woosh-pub-target-fs-wrap")?.hidden && id("woosh-pub-target-fs")?.checked);
      const useCf = Boolean(!id("woosh-pub-target-cf-wrap")?.hidden && id("woosh-pub-target-cf")?.checked);
      const useGit = Boolean(!id("woosh-pub-target-git-wrap")?.hidden && id("woosh-pub-target-git")?.checked);
      if (!useFs && !useCf && !useGit) {
        showResult(cmt("publish.errSelectTarget"), true);
        return;
      }

      const stagedList = await listStagedChangesWithMeta().catch(() => getPendingChanges());
      const stagedMap = new Map(stagedList.map((item) => [item.path, item]));
      const orderRank = {
        page: 1,
        asset: 1,
        deleted: 1,
        "delete-marker": 1,
        index: 2,
        "search-index": 3,
        config: 4,
        sitemap: 5,
        "sitemap-xml": 6,
        feed: 7,
      };
      const queue = checkedPaths
        .map((p) => stagedMap.get(p) || { path: p, kind: "page", status: "modified" })
        .sort((a, b) => (orderRank[a.status] || orderRank[a.kind] || 2) - (orderRank[b.status] || orderRank[b.kind] || 2));

      const btn = id("woosh-cfw-publish-selected");
      const btnLabel = id("woosh-cfw-publish-selected-label");
      if (btn) {
        btn.disabled = true;
        (btnLabel || btn).textContent = cmt("publish.publishingFiles", { count: queue.length });
      }

      try {
        let activeKeypair = null;
        if (useCf || useGit) {
          try {
            activeKeypair = await ensureUnlockedKeypair({
              promptTitle: cmt("publish.unlockToPublish"),
            });
          } catch (err) {
            if (err.code !== "KEYPAIR_UNLOCK_CANCELED") {
              showResult(cmt("publish.unlockFailed", { error: err.message }), true);
            }
            return;
          }
        }

        const filePayloads = [];
        const deletedQueue = [];
        const failed = [];
        for (const item of queue) {
          if (item.status === "deleted" || item.kind === "deleted") {
            deletedQueue.push(item);
            continue;
          }
          try {
            const loaded = await readPendingFileBinary(item.path);
            if (!loaded) throw new Error("Payload unavailable in OPFS/IDB");
            const isBin = Boolean(item.isBinary);
            const content = isBin
              ? loaded.bytes
              : new TextDecoder().decode(loaded.bytes);
            filePayloads.push({ item, content, contentType: loaded.contentType });
          } catch (loadErr) {
            failed.push(`Load ${item.path}: ${loadErr?.message || loadErr}`);
          }
        }

        if (filePayloads.length === 0 && deletedQueue.length === 0) {
          showResult(cmt("publish.abortLoad", { errors: failed.join("; ") }), true);
          emitWooshEvent(WOOSH_EVENTS.FLASH, {
            message: cmt("publish.flashNoFilesLoaded"),
            isError: true,
          });
          return;
        }

        const fsSucceeded = new Set();
        const cfSucceeded = new Set();
        const summaries = [];

        if (useFs) {
          try {
            const dirHandle = await getStoredDirHandle();
            if (!dirHandle || !(await verifyDirPermission(dirHandle, true))) {
              throw new Error("Master Directory permission not granted. Open Local Folder Prefs to reconnect.");
            }
            const fsRes = await publishStagedToFsDir([...queue], { dirHandle });
            for (const p of fsRes.written) fsSucceeded.add(p);
            for (const p of fsRes.deleted) fsSucceeded.add(p);
            for (const errItem of fsRes.failed) {
              failed.push(`FS ${errItem.path}: ${errItem.error}`);
            }
          } catch (fsErr) {
            failed.push(`FS API: ${fsErr.message}`);
          }
        }

        if (useCf) {
          for (const { item, content, contentType } of filePayloads) {
            try {
              const res = await publishToCfWorker({
                path: item.path,
                content,
                contentType: contentType || item.contentType || guessContentTypeForPath(item.path),
                keypair: activeKeypair,
              });
              cfSucceeded.add(item.path);
              summaries.push(`${res.path} (${res.tier})`);
            } catch (err) {
              failed.push(`CF ${item.path}: ${err.message}`);
            }
          }
          for (const delItem of deletedQueue) {
            failed.push(`CF ${delItem.path}: Remote deletion is not supported via CF Worker PUT`);
          }
        }

        let gitResult = null;
        if (useGit) {
          if (filePayloads.length > 0) {
            try {
              const customMsg = (id("woosh-pub-git-message")?.value || "").trim();
              let targetPromise = null;
              emitWooshEvent(WOOSH_EVENTS.PUBLISH_BATCH_TARGET, {
                targetId: "git",
                files: filePayloads.map(({ item, content }) => ({ path: item.path, content })),
                message:
                  customMsg ||
                  `WOOSH CMS batch publish (${filePayloads.length} file${filePayloads.length === 1 ? "" : "s"})`,
                keypair: activeKeypair,
                setPromise: (p) => {
                  targetPromise = p;
                },
              });
              if (!targetPromise) {
                throw new Error("Git Persister plugin did not respond.");
              }
              gitResult = await targetPromise;
            } catch (err) {
              failed.push(`Git commit: ${err.message}`);
            }
          }
          for (const delItem of deletedQueue) {
            failed.push(`Git ${delItem.path}: Remote git deletion tombstone is not yet supported`);
          }
        }

        const settledPaths = queue
          .map((item) => item.path)
          .filter((p) => {
            const isDel = deletedQueue.some((d) => d.path === p);
            if (useFs && !fsSucceeded.has(p)) return false;
            if (useCf && (isDel || !cfSucceeded.has(p))) return false;
            if (useGit && (isDel || !gitResult)) return false;
            return true;
          });

        if (settledPaths.length > 0) {
          await settlePublishedFiles(settledPaths);
          emitWooshEvent(WOOSH_EVENTS.CONTENT_CLEAN, {});
        }

        const parts = [];
        if (useFs && fsSucceeded.size > 0) {
          parts.push(`Local Folder: ${fsSucceeded.size} file(s)`);
        }
        if (useCf && cfSucceeded.size > 0) {
          parts.push(`CF Worker: ${cfSucceeded.size} file(s) [${summaries.join(", ")}]`);
        }
        if (gitResult) {
          parts.push(
            `Git: 1 atomic commit (${gitResult.commitSha ? gitResult.commitSha.slice(0, 8) : "ok"}, ${gitResult.filesCommitted} file(s))`
          );
        }

        if (failed.length === 0) {
          const msgInput = id("woosh-pub-git-message");
          if (msgInput) msgInput.value = "";
          showResult(parts.join(" · "));
          emitWooshEvent(WOOSH_EVENTS.FLASH, {
            message: cmt("publish.flashBatchOk", { count: parts.length }),
          });
        } else {
          showResult(
            `${parts.length ? parts.join(" · ") + " · " : ""}${cmt("publish.failedPrefix")} ${failed.join("; ")}. ${cmt("publish.unsettledNote")}`,
            true
          );
          emitWooshEvent(WOOSH_EVENTS.FLASH, {
            message: cmt("publish.flashBatchErr"),
            isError: true,
          });
        }
      } catch (err) {
        showResult(cmt("publish.batchFailed", { error: err?.message || err }), true);
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("publish.batchFailed", { error: err?.message || err }),
          isError: true,
        });
      } finally {
        emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
        await renderPendingChecklist();
        await renderSummary();
        updatePublishSelectedLabel();
      }
    });

    id("woosh-cfw-asset-file")?.addEventListener("change", () => {
      const f = id("woosh-cfw-asset-file")?.files?.[0];
      const assetPathInput = id("woosh-cfw-asset-path");
      if (f && assetPathInput && !assetPathInput.value.trim()) {
        assetPathInput.value = `assets/${f.name}`;
      }
    });

    id("woosh-cfw-publish-page")?.addEventListener("click", async () => {
      const btn = id("woosh-cfw-publish-page");
      if (btn) btn.disabled = true;
      try {
        const targetPath = normalizeSiteRelativePath(
          id("woosh-cfw-page-path")?.value?.trim() || "index.html"
        );
        const html = await this._requestCleanHtml("publish-single", targetPath);
        const res = await publishToCfWorker({
          path: targetPath,
          content: html,
          contentType: "text/html; charset=utf-8",
        });
        await settlePublishedFiles([targetPath]);
        emitWooshEvent(WOOSH_EVENTS.CONTENT_CLEAN, {});
        emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
        await renderPendingChecklist();
        const backupNote = res.backup
          ? cmt("publish.singleBackupNote", { versionId: res.backup.versionId })
          : "";
        showResult(
          cmt("publish.singlePublished", {
            path: res.path,
            size: res.size,
            tier: res.tier,
            backup: backupNote,
          })
        );
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("publish.singleFlash", { tier: res.tier }),
        });
      } catch (err) {
        showResult(cmt("publish.singleFailed", { error: err.message }), true);
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("publish.singleFailed", { error: err.message }),
          isError: true,
        });
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    id("woosh-cfw-upload-asset")?.addEventListener("click", async () => {
      const btn = id("woosh-cfw-upload-asset");
      if (btn) btn.disabled = true;
      try {
        const file = id("woosh-cfw-asset-file")?.files?.[0];
        if (!file) throw new Error(cmt("publish.chooseAssetErr"));
        const targetPath = id("woosh-cfw-asset-path")?.value?.trim() || `assets/${file.name}`;
        const res = await publishToCfWorker({
          path: targetPath,
          content: file,
          contentType: file.type || "application/octet-stream",
        });
        const backupNote = res.backup
          ? cmt("publish.singleBackupNote", { versionId: res.backup.versionId })
          : "";
        showResult(
          cmt("publish.assetUploaded", {
            path: res.path,
            size: res.size,
            tier: res.tier,
            backup: backupNote,
          })
        );
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("publish.assetFlash", { tier: res.tier }),
        });
      } catch (err) {
        showResult(cmt("publish.assetFailed", { error: err.message }), true);
        emitWooshEvent(WOOSH_EVENTS.FLASH, {
          message: cmt("publish.assetFailed", { error: err.message }),
          isError: true,
        });
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    id("woosh-cfw-load-versions")?.addEventListener("click", async () => {
      try {
        const targetPath = id("woosh-cfw-page-path")?.value?.trim() || "index.html";
        const data = await listCfWorkerVersions({ path: targetPath });
        const listEl = id("woosh-cfw-versions-list");
        if (!listEl) return;
        listEl.textContent = "";

        const versions = data?.versions || [];
        if (versions.length === 0) {
          listEl.textContent = cmt("publish.noBackups", { path: targetPath });
          return;
        }

        for (const ver of versions) {
          const row = document.createElement("div");
          row.style.cssText =
            "display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;";
          const info = document.createElement("span");
          info.textContent = cmt("publish.backupRowInfo", {
            versionId: ver.versionId,
            size: ver.size,
            date: new Date(ver.expiresAt).toLocaleDateString(),
          });
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "woosh-btn";
          btn.style.cssText = "min-height:28px;padding:4px 10px;font-size:0.78rem;";
          btn.textContent = cmt("publish.restoreBtn");
          btn.addEventListener("click", async () => {
            try {
              const restored = await restoreCfWorkerVersion({
                path: ver.path,
                versionId: ver.versionId,
              });
              showResult(
                cmt("publish.restored", {
                  path: restored.restored.path,
                  versionId: ver.versionId,
                  tier: restored.restored.tier,
                })
              );
              emitWooshEvent(WOOSH_EVENTS.FLASH, { message: cmt("publish.restoredFlash") });
            } catch (err) {
              showResult(cmt("publish.restoreFailed", { error: err.message }), true);
            }
          });
          row.append(info, btn);
          listEl.appendChild(row);
        }
      } catch (err) {
        showResult(cmt("publish.loadBackupsFailed", { error: err.message }), true);
      }
    });

    id("woosh-cfw-export-urls")?.addEventListener("click", async () => {
      try {
        const urlsTxt = await exportCfWorkerUrls({ format: "urls" });
        downloadAsBlob(urlsTxt || "", "woosh-urls.txt", "text/plain");
        const count = urlsTxt.trim() ? urlsTxt.trim().split("\n").length : 0;
        showResult(cmt("publish.exportedUrls", { count }));
      } catch (err) {
        showResult(cmt("publish.exportFailed", { error: err.message }), true);
      }
    });

    // ── Subscribe to WooshEngine Events ──
    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.OPEN_PUBLISH, () => openModal()),
      onWooshEvent("woosh:close-overlays", () => {
        closeModal();
        closeClearConfirm();
      }),
      onCmsLocaleChange(() => {
        applyCmsTranslationsToRoot(this.shadowRoot);
        renderSummary();
        renderPendingChecklist();
        updatePublishSelectedLabel();
      }),
      onWooshEvent(WOOSH_EVENTS.PERSIST_COMMIT, (e) => {
        const d = e.detail || {};
        if (d.action !== "save" && d.action !== "promote-draft") return;
        const cfPrefs = loadCfWorkerPrefs();
        const kpInfo = getStoredKeypairInfo();
        if (!cfPrefs.enabled || !cfPrefs.useAsDefaultSave || !cfPrefs.endpoint || !kpInfo) return;

        d.waitUntil?.(
          (async () => {
            const pageCfPath = normalizeSiteRelativePath(d.path || location.pathname);
            const batchList =
              Array.isArray(d.batchFiles) && d.batchFiles.length > 0
                ? d.batchFiles
                : [{ path: pageCfPath, content: d.html }];

            // Deduplicate preserving last content per normalized path
            const dedup = new Map();
            for (const f of batchList) {
              if (!f?.path) continue;
              const norm = normalizeSiteRelativePath(f.path);
              dedup.set(norm, { path: norm, content: f.content });
            }
            const filesToPush = Array.from(dedup.values());
            const succeededPaths = [];
            let primaryInfo = null;
            const failedMsgs = [];

            try {
              const kp = await ensureUnlockedKeypair({
                promptTitle: cmt("publish.unlockToPersist"),
              });
              for (const file of filesToPush) {
                try {
                  const info = await publishToCfWorker({
                    path: file.path,
                    content: file.content,
                    contentType: guessContentTypeForPath(file.path),
                    keypair: kp,
                  });
                  succeededPaths.push(file.path);
                  if (file.path === pageCfPath || !primaryInfo) {
                    primaryInfo = info;
                  }
                } catch (fileErr) {
                  failedMsgs.push(`${file.path}: ${fileErr.message}`);
                }
              }

              const gitPrefs = loadGitWorkerPrefs();
              const gitWillRun = Boolean(gitPrefs.enabled && gitPrefs.useOnPersist && gitPrefs.endpoint);
              if (!gitWillRun && succeededPaths.length > 0) {
                await settlePublishedFiles(succeededPaths);
              }

              d.results?.push({
                target: "cf",
                ok: failedMsgs.length === 0,
                info: primaryInfo,
                succeededPaths,
              });

              if (failedMsgs.length > 0) {
                d.reportWarning?.("cf-worker", failedMsgs.join("; "));
              }
            } catch (cfErr) {
              d.results?.push({ target: "cf", ok: false, succeededPaths: [] });
              d.reportWarning?.("cf-worker", cfErr.message);
            }
          })()
        );
      })
    );
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-cf-publisher")) {
  customElements.define("woosh-cf-publisher", CfPublisherPlugin);
}

registerWooshPlugin({
  id: "cms-cf-publisher",
  category: "cms",
  tagName: "woosh-cf-publisher",
  description: "Pre-publish checklist orchestrator and Cloudflare Worker publisher.",
});
