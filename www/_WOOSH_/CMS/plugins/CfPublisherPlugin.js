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

import { downloadAsBlob } from "../../lib/fileIO.js";
import {
  getPendingChanges,
  removePendingChanges,
  clearPendingChanges,
  getPendingFileContent,
  recordPendingChange,
  saveLocalPayload,
  normalizeSiteRelativePath,
  loadPersistPrefs,
  guessContentTypeForPath,
} from "../../lib/persistStore.js";
import { loadGitWorkerPrefs } from "../lib/gitWorkerClient.js";
import {
  loadCfWorkerPrefs,
  getStoredKeypairInfo,
  ensureUnlockedKeypair,
} from "../lib/cfWorkerAuth.js";
import {
  publishToCfWorker,
  exportCfWorkerUrls,
  listCfWorkerVersions,
  restoreCfWorkerVersion,
} from "../lib/cfWorkerClient.js";
import {
  WOOSH_EVENTS,
  emitWooshEvent,
  onWooshEvent,
  registerWooshPlugin,
} from "../../lib/engine.js";
import { cmt, onCmsLocaleChange, applyCmsTranslationsToRoot } from "../lib/cmsI18n.js";
import { getSystemRootPrefix } from "../../lib/siteConfigStore.js";

const SYS_ROOT = getSystemRootPrefix(null, import.meta.url);

/**
 * Unified Publish Modal & Cloudflare Worker Publisher Web Component.
 * @extends HTMLElement
 */
export class CfPublisherPlugin extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._unsubs = [];
    this._discoveredTargets = [];
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.render();
    this._bindEvents();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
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
    const cssUrl = new URL("../engine/WooshComponent.css", import.meta.url).href;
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
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 1rem;">
            <h2 style="margin: 0;"><svg-icon src="${SYS_ROOT}/ionicons/svg/cloud-upload.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.title">Publish &amp; Sync Site</span></h2>
            <button type="button" class="woosh-btn woosh-overlay-cancel" id="woosh-cfw-close-btn" data-cms-i18n-title="common.close" data-cms-i18n-aria-label="common.close" title="Close" aria-label="Close" style="min-height: 36px; min-width: 36px; padding: 4px 10px; font-size: 14px; border-radius: 8px;">✕</button>
          </div>
          <div style="max-height: 68vh; overflow-y: auto; padding-right: 6px;">
            <div id="woosh-cfw-draft-banner" class="woosh-cfw-draft-banner" hidden>
              <span data-cms-i18n-html="publish.draftBannerHtml">📝 <strong>Draft Page:</strong> Promote this draft to published (updates parent index &amp; sitemaps) before pushing live.</span>
              <button type="button" class="woosh-btn woosh-publish-btn" id="woosh-cfw-promote-draft-btn" style="min-height: 34px; padding: 5px 12px; font-size: 0.82rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.promoteBtn">Promote Draft &amp; Persist Dependents</span>
              </button>
            </div>

            <div id="woosh-cfw-config-summary" style="font-size: 0.85rem; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 14px; background: var(--background-main);"></div>

            <!-- Pre-Publish Batch Checklist -->
            <div class="woosh-form-group" id="woosh-cfw-pending-section">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
                <label style="margin: 0;"><span data-cms-i18n="publish.pendingHeading">Pending Edits Since Last Publication</span> (<span id="woosh-cfw-pending-count">0</span>)</label>
                <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                  <button type="button" class="woosh-btn" id="woosh-cfw-select-all" data-cms-i18n="publish.selectAll" style="min-height: 28px; padding: 3px 9px; font-size: 0.76rem;">Select All</button>
                  <button type="button" class="woosh-btn" id="woosh-cfw-select-none" data-cms-i18n="publish.selectNone" style="min-height: 28px; padding: 3px 9px; font-size: 0.76rem;">Select None</button>
                  <button type="button" class="woosh-btn" id="woosh-cfw-stage-current" data-cms-i18n="publish.stageCurrent" style="min-height: 28px; padding: 3px 9px; font-size: 0.76rem;">Stage Current Page</button>
                  <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-cfw-clear-pending" data-cms-i18n="publish.clearList" style="min-height: 28px; padding: 3px 9px; font-size: 0.76rem;">Clear List</button>
                </div>
              </div>
              <div id="woosh-cfw-pending-list" class="woosh-cfw-checklist"></div>

              <div id="woosh-pub-no-targets-notice" hidden data-cms-i18n="publish.noTargetsNotice" style="font-size: 0.82rem; padding: 9px 11px; border: 1px dashed var(--border); border-radius: 8px; margin-bottom: 10px; background: var(--background-main); color: var(--text-alt);">
                No remote publish targets are currently enabled. Enable CF Worker or Git Repo from Configuration below to publish pending edits remotely.
              </div>

              <div id="woosh-pub-targets-row" style="display: flex; gap: 14px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--background-main);">
                <label class="woosh-checkbox-label" id="woosh-pub-target-cf-wrap" style="font-size: 0.82rem;">
                  <input type="checkbox" id="woosh-pub-target-cf">
                  <span data-cms-i18n="publish.targetCf">CF Worker</span>
                </label>
                <label class="woosh-checkbox-label" id="woosh-pub-target-git-wrap" style="font-size: 0.82rem;">
                  <input type="checkbox" id="woosh-pub-target-git">
                  <span data-cms-i18n="publish.targetGit">Git Repo (1 atomic commit)</span>
                </label>
              </div>

              <div id="woosh-pub-git-msg-wrap" class="woosh-form-group" style="display: none; margin-bottom: 10px;">
                <label for="woosh-pub-git-message" data-cms-i18n="publish.gitMsgLabel" style="font-size: 0.8rem;">Git Commit Message (optional)</label>
                <input type="text" id="woosh-pub-git-message" data-cms-i18n-placeholder="publish.gitMsgPlaceholder" placeholder="WOOSH CMS batch publish" />
              </div>

              <div id="woosh-cfw-publish-selected-wrap" style="display: flex; justify-content: flex-end;">
                <button type="button" class="woosh-btn woosh-publish-btn" id="woosh-cfw-publish-selected">
                  <svg-icon src="${SYS_ROOT}/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span id="woosh-cfw-publish-selected-label" data-cms-i18n="publish.publishSelectedDefault">Publish Selected</span>
                </button>
              </div>
            </div>

            <div id="woosh-cfw-result" style="display: none; font-size: 0.85rem; padding: 10px 12px; border: 1px solid var(--success); border-radius: 8px; margin-bottom: 14px; background: rgba(4, 120, 87, 0.08);"></div>

            <details class="woosh-meta-section" id="woosh-cfw-override-details" style="margin-bottom: 12px;">
              <summary data-cms-i18n="publish.overrideSummary">Single File Override &amp; Asset Upload (CF Worker)</summary>
              <div class="woosh-meta-section-body">
                <div class="woosh-form-group">
                  <label for="woosh-cfw-page-path" data-cms-i18n="publish.currentPagePathLabel">Current Page Target Path</label>
                  <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <input type="text" id="woosh-cfw-page-path" style="flex: 1 1 220px;" placeholder="index.html">
                    <button type="button" class="woosh-btn woosh-save-btn" id="woosh-cfw-publish-page">
                      <svg-icon src="${SYS_ROOT}/ionicons/svg/rocket.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.publishSingleBtn">Publish Current Page Only</span>
                    </button>
                  </div>
                </div>

                <div class="woosh-form-group" style="margin-bottom: 0;">
                  <label for="woosh-cfw-asset-file" data-cms-i18n="publish.uploadAssetLabel">Upload Static or Big Asset (Auto-routed by Size)</label>
                  <div style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
                    <input type="text" id="woosh-cfw-asset-path" style="flex: 1 1 180px;" placeholder="assets/hero.png">
                    <input type="file" id="woosh-cfw-asset-file" style="flex: 1 1 180px; font-size: 0.85rem;">
                    <button type="button" class="woosh-btn" id="woosh-cfw-upload-asset" data-cms-i18n="publish.uploadAssetBtn" style="min-height: 38px; padding: 6px 12px;">Upload Asset</button>
                  </div>
                </div>
              </div>
            </details>

            <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px;">
              <button type="button" class="woosh-btn" id="woosh-cfw-load-versions" style="min-height: 36px; padding: 6px 12px; font-size: 0.85rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/time.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.listBackups">List Backups</span>
              </button>
              <button type="button" class="woosh-btn" id="woosh-cfw-export-urls" style="min-height: 36px; padding: 6px 12px; font-size: 0.85rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/download.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.exportUrls">Export wget -i URLs</span>
              </button>
              <a href="${SYS_ROOT}/CMS/cf-worker.html" class="woosh-btn" style="text-decoration: none; min-height: 36px; padding: 6px 12px; font-size: 0.85rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/settings.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.keysCfPrefs">Keys &amp; CF Prefs</span>
              </a>
              <a href="${SYS_ROOT}/CMS/git-worker.html" class="woosh-btn" style="text-decoration: none; min-height: 36px; padding: 6px 12px; font-size: 0.85rem;">
                <svg-icon src="${SYS_ROOT}/ionicons/svg/git-branch.svg" class="icon"></svg-icon> <span data-cms-i18n="publish.gitRepoPrefs">Git Repo Prefs</span>
              </a>
            </div>

            <div id="woosh-cfw-versions-list" style="font-size: 0.82rem;"></div>
          </div>
        </div>
      </div>

      <!-- CLEAR PENDING CONFIRMATION MODAL -->
      <div id="woosh-clear-pending-overlay" hidden style="position:fixed;inset:0;background:rgba(11,20,16,0.72);display:none;align-items:center;justify-content:center;z-index:10060;padding:16px;">
        <div style="background:var(--background-alt,#fff);color:var(--text-main,#23382b);border:1px solid var(--border,#cde2d3);border-radius:14px;padding:20px;width:min(420px,92vw);box-shadow:var(--shadow);">
          <h3 style="margin:0 0 10px 0;font-size:1.05rem;" data-cms-i18n="publish.clearConfirmTitle">Clear Pending Checklist?</h3>
          <p style="margin:0 0 16px 0;font-size:0.88rem;line-height:1.45;" data-cms-i18n="publish.clearConfirmDesc">Clear all tracked pending edits from the publication checklist?</p>
          <div style="display:flex;gap:10px;justify-content:flex-end;">
            <button type="button" class="woosh-btn" id="woosh-clear-cancel" data-cms-i18n="common.cancel">Cancel</button>
            <button type="button" class="woosh-btn woosh-delete-btn" id="woosh-clear-confirm" data-cms-i18n="publish.clearList">Clear List</button>
          </div>
        </div>
      </div>
    `;
    applyCmsTranslationsToRoot(this.shadowRoot);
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

    const renderSummary = () => {
      const prefs = loadCfWorkerPrefs();
      const persistPrefs = loadPersistPrefs();
      const kpInfo = getStoredKeypairInfo();
      const externalTargets = queryExternalTargets();
      const gitDesc = externalTargets.find((t) => t.id === "git");
      const cfEnabled = Boolean(prefs.enabled);
      const gitEnabled = Boolean(gitDesc?.enabled);
      const anyRemoteEnabled = cfEnabled || gitEnabled;

      const summaryEl = id("woosh-cfw-config-summary");
      if (summaryEl) {
        summaryEl.textContent = "";

        const activeTargets = [];
        if (persistPrefs.useOpfs) activeTargets.push("OPFS (SW)");
        if (persistPrefs.useSwCache) activeTargets.push("SW Cache");
        if (persistPrefs.useDownload) activeTargets.push("Download");
        if (persistPrefs.useFsApi) activeTargets.push("FS API");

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

        if (anyRemoteEnabled) {
          const line3 = document.createElement("div");
          if (!kpInfo) {
            line3.textContent = cmt("publish.summaryKeyMissing");
          } else if (kpInfo.encrypted && !kpInfo.unlocked) {
            line3.textContent = cmt("publish.summaryKeyLocked", { keyId: kpInfo.keyId });
          } else {
            line3.textContent = cmt("publish.summaryKeyReady", { keyId: kpInfo.keyId });
          }
          summaryEl.appendChild(line3);
        } else {
          const emptyLine = document.createElement("div");
          emptyLine.textContent = cmt("publish.summaryNoRemote");
          summaryEl.appendChild(emptyLine);
        }

        const line4 = document.createElement("div");
        line4.textContent = cmt("publish.summaryLocalTargets", {
          targets: activeTargets.length ? activeTargets.join(", ") : cmt("publish.summaryNone"),
        });
        summaryEl.appendChild(line4);
      }

      const targetsRow = id("woosh-pub-targets-row");
      const noTargetsNotice = id("woosh-pub-no-targets-notice");
      const cfWrap = id("woosh-pub-target-cf-wrap");
      const gitWrap = id("woosh-pub-target-git-wrap");
      const cfCb = id("woosh-pub-target-cf");
      const gitCb = id("woosh-pub-target-git");
      const msgWrap = id("woosh-pub-git-msg-wrap");
      const publishBtnWrap = id("woosh-cfw-publish-selected-wrap");
      const overrideDetails = id("woosh-cfw-override-details");
      const loadVersionsBtn = id("woosh-cfw-load-versions");
      const exportUrlsBtn = id("woosh-cfw-export-urls");

      if (targetsRow) targetsRow.hidden = !anyRemoteEnabled;
      if (noTargetsNotice) noTargetsNotice.hidden = anyRemoteEnabled;
      if (publishBtnWrap) publishBtnWrap.hidden = !anyRemoteEnabled;
      if (cfWrap) cfWrap.hidden = !cfEnabled;
      if (gitWrap) gitWrap.hidden = !gitEnabled;
      if (overrideDetails) overrideDetails.hidden = !cfEnabled;
      if (loadVersionsBtn) loadVersionsBtn.hidden = !cfEnabled;
      if (exportUrlsBtn) exportUrlsBtn.hidden = !cfEnabled;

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
      const cfCb = id("woosh-pub-target-cf");
      const gitCb = id("woosh-pub-target-git");
      const msgWrap = id("woosh-pub-git-msg-wrap");
      if (!btn || !listEl) return;

      const checkedCount = listEl.querySelectorAll(".woosh-cfw-item-check:checked").length;
      const useCf = Boolean(!id("woosh-pub-target-cf-wrap")?.hidden && cfCb?.checked);
      const useGit = Boolean(!id("woosh-pub-target-git-wrap")?.hidden && gitCb?.checked);
      if (msgWrap) {
        msgWrap.style.display = useGit ? "block" : "none";
      }
      btn.disabled = checkedCount === 0 || (!useCf && !useGit);
      const labelTarget = btnLabel || btn;
      if (useCf && useGit) {
        labelTarget.textContent = cmt("publish.publishSelectedCfGit", { count: checkedCount });
      } else if (useGit) {
        labelTarget.textContent = cmt("publish.commitSelectedGit", { count: checkedCount });
      } else {
        labelTarget.textContent = cmt("publish.publishSelectedCf", { count: checkedCount });
      }
    };

    id("woosh-pub-target-cf")?.addEventListener("change", updatePublishSelectedLabel);
    id("woosh-pub-target-git")?.addEventListener("change", updatePublishSelectedLabel);

    const renderPendingChecklist = () => {
      const listEl = id("woosh-cfw-pending-list");
      const countEl = id("woosh-cfw-pending-count");
      if (!listEl) return;

      const pending = getPendingChanges();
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
        pathSpan.textContent = item.path;
        pathSpan.title = item.path;

        label.append(cb, pathSpan);

        const kindTag = document.createElement("span");
        kindTag.className = "woosh-cfw-tag";
        kindTag.textContent = item.kind || "page";

        const tierTag = document.createElement("span");
        tierTag.className = "woosh-cfw-tag";
        const bytes = Number(item.size || 0);
        const kb = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;
        const predictedTier = bytes > defaultThreshold ? "kv" : "static";
        tierTag.textContent = cfPrefs.enabled ? `${kb} · ${predictedTier}` : kb;

        const discardBtn = document.createElement("button");
        discardBtn.type = "button";
        discardBtn.className = "woosh-btn";
        discardBtn.title = cmt("publish.removeFromPendingTitle", { path: item.path });
        discardBtn.style.cssText = "min-height:24px;min-width:24px;padding:2px 6px;font-size:0.72rem;";
        discardBtn.textContent = "✕";
        discardBtn.addEventListener("click", async () => {
          await removePendingChanges([item.path]);
          renderPendingChecklist();
          emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
        });

        row.append(label, kindTag, tierTag, discardBtn);
        listEl.appendChild(row);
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

    const closeModal = () => {
      cfOverlay?.setAttribute("hidden", "");
      cfOverlay?.classList.remove("visible");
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

      const isDraft = await this._isCurrentDraft();
      if (draftBanner) {
        if (isDraft) draftBanner.removeAttribute("hidden");
        else draftBanner.setAttribute("hidden", "");
      }

      renderSummary();
      renderPendingChecklist();
      cfOverlay.removeAttribute("hidden");
      cfOverlay.classList.add("visible");
    };

    id("woosh-cfw-close-btn")?.addEventListener("click", closeModal);
    cfOverlay?.addEventListener("click", (e) => {
      if (e.target === cfOverlay) closeModal();
    });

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
      renderPendingChecklist();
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
        recordPendingChange({ path: targetPath, kind: "page", content: html, targets: ["staged"] });
        renderPendingChecklist();
        emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
        showResult(cmt("publish.stagedOk", { path: targetPath }));
      } catch (err) {
        showResult(cmt("publish.stageFailed", { error: err.message }), true);
      }
    });

    const closeClearConfirm = () => {
      if (clearOverlay) {
        clearOverlay.style.display = "none";
        clearOverlay.setAttribute("hidden", "");
      }
    };
    id("woosh-cfw-clear-pending")?.addEventListener("click", () => {
      if (clearOverlay) {
        clearOverlay.removeAttribute("hidden");
        clearOverlay.style.display = "flex";
      }
    });
    id("woosh-clear-cancel")?.addEventListener("click", closeClearConfirm);
    id("woosh-clear-confirm")?.addEventListener("click", async () => {
      closeClearConfirm();
      await clearPendingChanges();
      renderPendingChecklist();
      emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
      showResult(cmt("publish.cleared"));
    });

    // ── Publish Selected Batch (CF Worker + Pluggable Batch Targets via DOM events) ──
    id("woosh-cfw-publish-selected")?.addEventListener("click", async () => {
      const checkedPaths = Array.from(
        id("woosh-cfw-pending-list")?.querySelectorAll(".woosh-cfw-item-check:checked") || []
      ).map((cb) => cb.dataset.path);

      if (checkedPaths.length === 0) {
        showResult(cmt("publish.errSelectFile"), true);
        return;
      }

      const useCf = Boolean(id("woosh-pub-target-cf")?.checked);
      const useGit = Boolean(id("woosh-pub-target-git")?.checked);
      if (!useCf && !useGit) {
        showResult(cmt("publish.errSelectTarget"), true);
        return;
      }

      const pendingMap = new Map(getPendingChanges().map((item) => [item.path, item]));
      const orderRank = {
        page: 1,
        asset: 1,
        "delete-marker": 1,
        index: 2,
        "search-index": 3,
        config: 4,
        sitemap: 5,
        "sitemap-xml": 6,
        feed: 7,
      };
      const queue = checkedPaths
        .map((p) => pendingMap.get(p) || { path: p, kind: "page" })
        .sort((a, b) => (orderRank[a.kind] || 2) - (orderRank[b.kind] || 2));

      const btn = id("woosh-cfw-publish-selected");
      const btnLabel = id("woosh-cfw-publish-selected-label");
      if (btn) {
        btn.disabled = true;
        (btnLabel || btn).textContent = cmt("publish.publishingFiles", { count: queue.length });
      }

      try {
        let activeKeypair;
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

        const filePayloads = [];
        const failed = [];
        for (const item of queue) {
          try {
            const content = await getPendingFileContent(item.path);
            filePayloads.push({ item, content });
          } catch (loadErr) {
            failed.push(`Load ${item.path}: ${loadErr?.message || loadErr}`);
          }
        }

        if (filePayloads.length === 0) {
          showResult(cmt("publish.abortLoad", { errors: failed.join("; ") }), true);
          emitWooshEvent(WOOSH_EVENTS.FLASH, {
            message: cmt("publish.flashNoFilesLoaded"),
            isError: true,
          });
          return;
        }

        const cfSucceeded = new Set();
        const summaries = [];

        if (useCf) {
          for (const { item, content } of filePayloads) {
            try {
              const res = await publishToCfWorker({
                path: item.path,
                content,
                contentType: item.contentType || guessContentTypeForPath(item.path),
                keypair: activeKeypair,
              });
              cfSucceeded.add(item.path);
              summaries.push(`${res.path} (${res.tier})`);
            } catch (err) {
              failed.push(`CF ${item.path}: ${err.message}`);
            }
          }
        }

        let gitResult = null;
        if (useGit) {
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

        const settledPaths = filePayloads
          .map(({ item }) => item.path)
          .filter((p) => (!useCf || cfSucceeded.has(p)) && (!useGit || Boolean(gitResult)));

        if (settledPaths.length > 0) {
          await removePendingChanges(settledPaths);
          emitWooshEvent(WOOSH_EVENTS.CONTENT_CLEAN, {});
        }

        const parts = [];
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
        renderPendingChecklist();
        renderSummary();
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
        await removePendingChanges([targetPath]);
        emitWooshEvent(WOOSH_EVENTS.CONTENT_CLEAN, {});
        emitWooshEvent(WOOSH_EVENTS.PENDING_UPDATED, {});
        renderPendingChecklist();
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
                await removePendingChanges(succeededPaths);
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
