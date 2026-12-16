/**
 * @file GitPersisterPlugin.js
 * @module woosh/cms/plugins/GitPersisterPlugin
 * @description Headless CMS Web Component plugin (`<woosh-git-persister>`) implementing
 * atomic single-commit Git repository persistence (GitHub, GitLab, Codeberg/Forgejo/Gitea,
 * or Plain Git via dedicated Git Worker / VPS) communicating strictly via DOM events.
 *
 * Uses the same shared ECDSA P-256 publisher keypair (`cfWorkerAuth.js`) as the CF Worker
 * and automatically skips committing when disabled (default) or unconfigured.
 *
 * @customElement woosh-git-persister
 * @listens woosh:query-publish-targets - Advertises Git target readiness to Publish Modal.
 * @listens woosh:persist-commit - Performs single atomic commit of page + dependents on Persist/Promote.
 * @listens woosh:publish-batch-target - Performs single atomic commit of selected batch files.
 * @license AGPL-3.0-only
 */

import { removePendingChanges, normalizeSiteRelativePath } from "../../../lib/persistStore.js";
import { loadCfWorkerPrefs, getStoredKeypairInfo, ensureUnlockedKeypair } from "../../lib/cfWorkerAuth.js";
import { loadGitWorkerPrefs, commitToGitWorker } from "../../lib/gitWorkerClient.js";
import {
  WOOSH_EVENTS,
  onWooshEvent,
  registerWooshPlugin,
} from "../../../engine/WooshBaseEngine.js";
import { cmt } from "../../lib/cmsI18n.js";

/**
 * Headless Git Repository Persistence Web Component plugin.
 * @extends HTMLElement
 */
const BaseHTMLElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

export class GitPersisterPlugin extends BaseHTMLElement {
  constructor() {
    super();
    this._unsubs = [];
  }

  connectedCallback() {
    this.setAttribute("data-woosh-artifact", "true");
    this.style.display = "none";
    this._bindEvents();
  }

  disconnectedCallback() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];
  }

  _bindEvents() {
    this._unsubs.forEach((fn) => fn());
    this._unsubs = [];

    this._unsubs.push(
      onWooshEvent(WOOSH_EVENTS.QUERY_PUBLISH_TARGETS, (e) => {
        const targets = e.detail?.targets;
        if (!Array.isArray(targets)) return;
        const gitPrefs = loadGitWorkerPrefs();
        const enabled = Boolean(gitPrefs.enabled);
        const ready = Boolean(enabled && gitPrefs.endpoint);
        targets.push({
          id: "git",
          label: cmt("publish.targetGit"),
          enabled,
          ready,
          supportsCommitMessage: true,
          summaryLine: enabled
            ? cmt("git.summaryEnabled", {
                provider: gitPrefs.provider,
                target: gitPrefs.repo || gitPrefs.endpoint || "configured",
                branch: gitPrefs.branch,
              })
            : cmt("git.summaryDisabled"),
        });
      }),

      onWooshEvent(WOOSH_EVENTS.PERSIST_COMMIT, (e) => {
        const d = e.detail || {};
        const batchFiles = Array.isArray(d.batchFiles) ? d.batchFiles : [];
        const gitPrefs = loadGitWorkerPrefs();
        if (!gitPrefs.enabled || !gitPrefs.useOnPersist || !gitPrefs.endpoint || batchFiles.length === 0) {
          return;
        }

        d.waitUntil?.(
          (async () => {
            const committedPaths = batchFiles.map((f) => normalizeSiteRelativePath(f.path));
            try {
              const activeKp = await ensureUnlockedKeypair({
                promptTitle: cmt("git.unlockToCommit"),
              });
              const pagePath = normalizeSiteRelativePath(d.path || location.pathname);
              const verb = d.action === "promote-draft" ? "Publish draft" : "Update";
              const info = await commitToGitWorker({
                files: batchFiles,
                message: `${verb} ${pagePath} (${batchFiles.length} file${batchFiles.length === 1 ? "" : "s"})`,
                keypair: activeKp,
              });
              const cfPrefs = loadCfWorkerPrefs();
              const cfWillAutoRun = Boolean(
                cfPrefs.enabled && cfPrefs.useAsDefaultSave && cfPrefs.endpoint && getStoredKeypairInfo()
              );
              if (!cfWillAutoRun) {
                await removePendingChanges(committedPaths);
              }
              d.results?.push({
                target: "git",
                ok: true,
                info,
                succeededPaths: committedPaths,
              });
            } catch (gitErr) {
              d.results?.push({
                target: "git",
                ok: false,
                succeededPaths: [],
              });
              d.reportWarning?.("git-worker", gitErr.message);
            }
          })()
        );
      }),

      onWooshEvent(WOOSH_EVENTS.PUBLISH_BATCH_TARGET, (e) => {
        const d = e.detail || {};
        if (d.targetId !== "git" || typeof d.setPromise !== "function") return;
        d.setPromise(
          commitToGitWorker({
            files: d.files || [],
            message: d.message,
            keypair: d.keypair,
          })
        );
      })
    );
  }
}

if (typeof customElements !== "undefined" && !customElements.get("woosh-git-persister")) {
  customElements.define("woosh-git-persister", GitPersisterPlugin);
}

registerWooshPlugin({
  id: "cms-git-persister",
  category: "cms",
  tagName: "woosh-git-persister",
  description: "Atomic multi-file Git commit persister via dedicated Git Worker.",
});
