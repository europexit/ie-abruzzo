/**
 * @file cmsI18n.js
 * @module woosh/cms/lib/cmsI18n
 * @description Isolated CMS UI localization helper built on top of the standard
 * `I18nEngine` from `I18nProvider.js`.
 *
 * Scoped specifically to the WOOSH CMS authoring chrome (floating toolbar,
 * Social Mode post composer, reachable Social Mode modals, and Site Configuration
 * language preference). Intentionally maintains an isolated `I18nEngine` instance
 * so CMS translations never alter the host website's `<html lang>` / `dir` or
 * collide with visitor-facing `<i18n-provider>` dictionaries.
 *
 * @license AGPL-3.0-only
 */

import { I18nEngine } from "../../plugins/vanilla/i18n-provider/I18nProvider.js";
import { createNSStore } from "../../lib/nsstore.js";
import { resolveConfiguredSystemFolder } from "../../lib/siteConfigStore.js";

const CMS_CONFIG_HREF = `/${resolveConfiguredSystemFolder(null, import.meta.url)}/CMS/config.html`;

export const CMS_LOCALE_STORAGE_KEY = "woosh.cmsLocale";
export const CMS_LOCALE_CHANGE_EVENT = "woosh:cms-locale-change";

const CMS_LANGUAGE_PREFS = new Set(["auto", "en", "it"]);

const EN_MESSAGES = {
  "common.close": "Close",
  "common.cancel": "Cancel",

  // ── Toolbar & Flashes (WooshEngine) ─────────────────────────────────────────
  "toolbar.edit.label": "Edit",
  "toolbar.edit.title": "Toggle Edit Mode",
  "toolbar.import.label": "Import",
  "toolbar.import.title": "Import HTML Document",
  "toolbar.sitemap.label": "Sitemap",
  "toolbar.sitemap.title": "Sitemap & Order Re-arranger",
  "toolbar.undo.label": "Undo",
  "toolbar.undo.title": "Undo (Ctrl+Z)",
  "toolbar.redo.label": "Redo",
  "toolbar.redo.title": "Redo (Ctrl+Y)",
  "toolbar.snap.label": "Snap",
  "toolbar.snap.title": "Save Snapshot/Version",
  "toolbar.save.label": "Persist",
  "toolbar.save.title": "Persist Page & Dependent Files (Ctrl+S)",
  "toolbar.draft.label": "Draft",
  "toolbar.draft.title":
    "Draft page: excluded from sitemaps & indexers. Click to open Publish and promote.",
  "toolbar.publish.label": "Publish",
  "toolbar.publish.title": "Review Pending Edits & Publish",
  "toolbar.publish.draftTitle": "Draft page: promote draft or batch publish",
  "toolbar.download.label": "Download",
  "toolbar.download.title": "Download HTML file",
  "toolbar.clone.label": "New Page",
  "toolbar.clone.title": "Create New Page",
  "toolbar.delete.label": "Delete",
  "toolbar.delete.title": "Delete this page",
  "toolbar.config.label": "Config",
  "toolbar.config.title": "Open Site Configuration",
  "toolbar.ai.label": "AI",
  "toolbar.ai.title": "AI Page Assistant (Gemini & Anthropic)",
  "toolbar.plugins.label": "Plugins",
  "toolbar.plugins.title": "Open Plugin Manager & Catalog",
  "toolbar.sri.label": "SRI",
  "toolbar.sri.title": "SRI Integrity & External URI Generator",
  "toolbar.toggle.hide": "Hide",
  "toolbar.toggle.show": "Show",
  "toolbar.toggle.hideTitle": "Click to hide toolbar · Hold to move",
  "toolbar.toggle.showTitle": "Click to show toolbar · Hold to move",
  "toolbar.toggle.hideAria": "Hide toolbar (click) or move toolbar (hold)",
  "toolbar.toggle.showAria": "Show toolbar (click) or move toolbar (hold)",
  "toolbar.uploadDisabled":
    "Upload disabled: connect File System API directory, enable Git Worker, or configure Cloudflare Worker API (OPFS is disabled)",
  "toolbar.uploadTitle": "Upload Asset to {dir} ({targets})",
  "toolbar.install.label": "Install App",
  "toolbar.install.title": "Install WOOSH CMS Editor as an offline PWA",
  "toolbar.offline": "Offline",
  "toolbar.staged.title": "Inspect staged OPFS diffs or discard local edits",
  "toolbar.staged.heading": "Staged OPFS Modifications",
  "toolbar.staged.empty": "No local OPFS modifications staged.",

  "flash.noBlockEditor":
    '⚠️ No <block-editor> tag found on this page. Content editing requires a <block-editor id="woosh-editable-content"> container.',
  "flash.multipleBlockEditors":
    "⚠️ Warning: Found {count} <block-editor> tags on this page. Only ONE <block-editor> container is supported per page.",
  "flash.socialEditOn": "Social edit mode ON",
  "flash.editOn": "Edit mode ON — click any block to edit",
  "flash.editOff": "Edit mode OFF",
  "flash.lifecycleWarn":
    "⚠️ {count} component task(s) timed out or warned during {phase} (see console).",
  "flash.persistWarn": "⚠️ Persisted with {count} component warning(s): {details}",
  "flash.persistCfGit":
    "✅ Persisted, published to CF Worker & committed {count} file(s) to Git!",
  "flash.persistGit": "✅ Persisted & committed {count} file(s) to Git ({branch})!",
  "flash.persistCf": "✅ Persisted ({targets}) & published to CF Worker ({tier} tier)!",
  "flash.persistDir":
    "✅ Persisted directly to site folder & {targets}! Sitemaps & feeds updated.",
  "flash.persistLocal": "✅ Persisted ({targets})! Sitemaps & feeds updated.",
  "flash.persistFailed": "Persist failed: {error}",
  "flash.draftWarn": "⚠️ Draft promoted with {count} component warning(s) (see console).",
  "flash.draftCfGit":
    "🚀 Draft promoted, published to CF Worker & committed {count} file(s) atomically to Git!",
  "flash.draftGit": "🚀 Draft promoted & committed {count} file(s) atomically to Git!",
  "flash.draftCf": "🚀 Draft promoted & published to CF Worker!",
  "flash.draftLocal":
    "🚀 Draft promoted! Parent index, sitemaps, and feeds persisted and queued.",
  "flash.draftFailed": "Draft promotion failed: {error}",
  "flash.draftPublishPluginDisabled":
    "⚠️ Enable the Publish plugin in Plugins to open the Publish modal, or promote/edit woosh-status in Meta/Head.",
  "flash.localConfigMissing":
    "⚠️ Local site configuration page not found at {path} on this domain. Add CMS config HTML pages locally to edit global settings on this site.",
  "flash.localStore": "local store",

  // ── Social Post Composer (BlockEditor) ──────────────────────────────────────
  "social.ariaLabel": "Social Post Composer",
  "social.title": "Social Post",
  "social.subtitle": "Single <pre> post · metadata syncs into <head> automatically",
  "social.doneBtn": "Done Editing",
  "social.meta.heading": "Basic Metadata (<head>)",
  "social.meta.resetBtn": "Auto-fill from post",
  "social.meta.titleLabel": "Title",
  "social.meta.titlePlaceholder": "Auto-filled from first line of post...",
  "social.meta.descLabel": "Description",
  "social.meta.descPlaceholder": "Auto-filled from post content...",
  "social.meta.authorLabel": "Author",
  "social.meta.authorPlaceholder": "Auto-filled from site configuration...",
  "social.meta.dateLabel": "Date",
  "social.meta.breadcrumbLabel": "BreadcrumbList (JSON-LD)",
  "social.meta.breadcrumbSyncBtn": 'Sync from rel="up"',
  "social.meta.breadcrumbEmpty": 'No BreadcrumbList yet — click Sync from rel="up" after setting a parent link.',
  "social.top.heading": "Top Image (Max 1)",
  "social.top.uploadBtn": "Upload Image",
  "social.top.urlPlaceholder": "Image URL or /path/to/image.jpg",
  "social.top.urlAria": "Top image URL",
  "social.top.setBtn": "Set",
  "social.top.uploadHint":
    "No upload targets active. Connect a Master Directory, Git Worker, or Cloudflare Worker in CMS Config to upload files, or paste a URL above.",
  "social.top.altLabel": "Alt text",
  "social.top.altPlaceholder": "Describe this image...",
  "social.top.removeBtn": "Remove Top Image",
  "social.body.heading": "Post Content (<pre>)",
  "social.body.placeholder": "Write your post... Press Enter for a new line.",
  "social.body.hint": "Press Enter for a line break (CR). Metadata auto-fills as you type.",
  "social.attach.heading": "Bottom Attachments",
  "social.attach.uploadBtn": "Upload & Attach",
  "social.attach.urlPlaceholder": "Attachment URL (images show inline, files link)",
  "social.attach.urlAria": "Attachment URL",
  "social.attach.labelPlaceholder": "Optional alt / link label",
  "social.attach.labelAria": "Attachment label",
  "social.attach.addBtn": "Attach",
  "social.attach.imagesLabel": "Inline Images",
  "social.attach.filesLabel": "Linked Files",
  "social.attach.imgAltPlaceholder": "Image alt text...",
  "social.attach.imgAltAria": "Alt text for image {num}",
  "social.attach.fileLabelPlaceholder": "Link label...",
  "social.attach.fileLabelAria": "Label for attached file {num}",
  "social.attach.removeBtn": "Remove",

  // ── Page Actions Modals (PageActionsPlugin) ─────────────────────────────────
  "pageActions.loadPageBtn": "🚀 Load Page",
  "pageActions.currentPageSuffix": "{message} (Current Page)",
  "pageActions.clone.title": "Create New Page",
  "pageActions.clone.pathLabel": "Path / Filename",
  "pageActions.clone.pathPlaceholder": "e.g. /docs/new-page or new-page.html",
  "pageActions.clone.relupLabelHtml": 'Parent Link (<code>link rel="up"</code>)',
  "pageActions.clone.relupSibling": "Same as current page (sibling)",
  "pageActions.clone.relupChild": "Current page (child)",
  "pageActions.clone.relupNone": "None (set manually later)",
  "pageActions.clone.confirm": "Create Draft Page",
  "pageActions.clone.confirmPublished": "Create & Publish Page",
  "pageActions.clone.modeHintDraft":
    "Workflow: new page will be saved as a draft (excluded from sitemaps & indexers until promoted).",
  "pageActions.clone.modeHintPublished":
    "Workflow: Save as Published is enabled — new page will be marked published and indexed immediately.",
  "pageActions.clone.targetHint": "Target file: {path}",
  "pageActions.clone.relupWillSet": 'Will set: <link rel="up" href="{href}"{titleAttr}>',
  "pageActions.clone.relupWarnNone":
    'No <link rel="up"> will be set. Remember to set it manually (via Meta or Source Studio) so breadcrumbs and sitemaps know its parent.',
  "pageActions.clone.relupWarnMissing":
    'Current page has no <link rel="up">, so none will be set on the new page. You can set it manually later.',
  "pageActions.clone.invalidPath": "Invalid page path.",
  "pageActions.clone.manualUpNoneReminder": ' — ⚠️ Remember to set link[rel="up"] manually!',
  "pageActions.clone.manualUpMissingReminder": ' — ⚠️ No link[rel="up"] set.',
  "pageActions.clone.breadcrumbWarnCurrentMissing":
    "Current page has no JSON-LD BreadcrumbList, so the new child page's BreadcrumbList was left empty.",
  "pageActions.clone.createdLoadable": "🚀 Draft page created: {path}{reminder}",
  "pageActions.clone.createdStaged":
    "📥 Draft page saved ({targets}) & staged for Publish: {path}{reminder}",
  "pageActions.clone.createdPublishedLoadable":
    "🚀 Published page created & indexed: {path}{reminder}",
  "pageActions.clone.createdPublishedStaged":
    "📥 Published page saved ({targets}) & indexed for publishing: {path}{reminder}",
  "pageActions.clone.failed": "Failed to create page: {error}",
  "pageActions.snap.title": "Save Version Snapshot",
  "pageActions.snap.label": "Snapshot Label",
  "pageActions.snap.placeholder": "Version label",
  "pageActions.snap.defaultPrefix": "Version",
  "pageActions.snap.confirm": "Save Snapshot",
  "pageActions.snap.noEditor": "No <block-editor> found to snapshot.",
  "pageActions.snap.saved": '📸 Snapshot saved: "{label}"',
  "pageActions.delete.title": "Stage Page Deletion in OPFS",
  "pageActions.delete.prompt":
    'Stage deletion for "{name}"? It will return 404 in your local OPFS preview until you discard or publish the change.',
  "pageActions.delete.confirm": "Stage Deletion",
  "pageActions.delete.marked": '✅ Deletion staged in OPFS for "{name}" (404 preview active).',
  "pageActions.delete.failed": "Deletion failed: {error}",
  "pageActions.socialImport.title": "Replace Content with Import",
  "pageActions.socialImport.bodyHtml":
    "Importing an HTML file will <strong>substitute the entire content</strong> of this post (body, top image, and attachments) with the imported document. You can undo immediately afterward if needed.",
  "pageActions.socialImport.confirm": "Proceed & Choose File",
  "pageActions.import.warn": "⚠️ HTML imported with {count} warning(s) (see console).",
  "pageActions.import.ok": "✅ HTML document imported and cleaned.",
  "pageActions.import.failed": "Import failed: {error}",
  "pageActions.download.warn": "⚠️ Downloaded {filename} with {count} component warning(s).",
  "pageActions.download.ok": "📥 Downloaded: {filename}",
  "pageActions.download.failed": "Download failed: {error}",

  // ── Sitemap Editor (SitemapEditor) ──────────────────────────────────────────
  "sitemap.titleDesktop": "Sitemap Re-arranger & Page Order Editor",
  "sitemap.titleMobile": "Sitemap Re-arranger",
  "sitemap.infoBtnTitle": "Show help info",
  "sitemap.infoBtnAria": "Toggle info",
  "sitemap.infoBannerHtml":
    "<strong>Page Order Source of Truth:</strong> Page progression and Previous/Next sequence are inferred directly from their position in the sitemap. Removing a page marks it as a commented draft.",
  "sitemap.tab.foldersDesktop": "Folders & Hierarchy",
  "sitemap.tab.foldersMobile": "Folders",
  "sitemap.tab.sequenceDesktop": "Linear Sequence (Prev/Next)",
  "sitemap.tab.sequenceMobile": "Sequence",
  "sitemap.tab.draftsDesktop": "Drafts (Commented)",
  "sitemap.tab.draftsMobile": "Drafts",
  "sitemap.tab.unlistedDesktop": "Unlisted Pages",
  "sitemap.tab.unlistedMobile": "Unlisted",
  "sitemap.loading": "⏳ Loading site map structure...",
  "sitemap.sourcePrefix": "Source:",
  "sitemap.reindexDesktop": "Reindex from XML",
  "sitemap.reindexMobile": "Reindex",
  "sitemap.reindexTitle": "Rebuild sitemap.html order and metadata from sitemap.xml",
  "sitemap.saveDesktop": "Save Sitemap Order",
  "sitemap.saveMobile": "Save",
  "sitemap.saving": "⏳ Saving...",
  "sitemap.saved": "✅ Saved!",
  "sitemap.rootFolder": "Root ( / )",
  "sitemap.pageCount_one": "{count} page",
  "sitemap.pageCount_other": "{count} pages",
  "sitemap.emptyFoldersHtml":
    "No active pages found in sitemap. You can rebuild from <code>sitemap.xml</code> or check the Unlisted Pages / Drafts tabs.",
  "sitemap.emptyReindexBtn": "🔄 Reindex from sitemap.xml",
  "sitemap.moveFolderUpDesktop": "Move Folder Up",
  "sitemap.moveFolderDownDesktop": "Move Folder Down",
  "sitemap.moveFolderMobile": "Folder",
  "sitemap.moveFolderUpTitle": "Move entire folder before preceding folder/page",
  "sitemap.moveFolderDownTitle": "Move entire folder after succeeding folder/page",
  "sitemap.priorityBadge": "Priority: {val}",
  "sitemap.moveUpTitle": "Move page up",
  "sitemap.moveDownTitle": "Move page down",
  "sitemap.removeBtn": "🗑️ Remove",
  "sitemap.removeTitle": "Exclude from sitemap (preserve as draft)",
  "sitemap.emptySeq": "No active pages in sitemap.",
  "sitemap.seqNote":
    "The order below determines the exact Prev and Next reading progression on your site. Page #1 is first, Page #2 comes next, and so on:",
  "sitemap.prevLabel": "Prev:",
  "sitemap.nextLabel": "Next:",
  "sitemap.noneFirst": "(None - First Page)",
  "sitemap.noneLast": "(None - Last Page)",
  "sitemap.moveSeqUpTitle": "Move up in sequence",
  "sitemap.moveSeqDownTitle": "Move down in sequence",
  "sitemap.draftsEmptyTitle": "✨ No draft pages in sitemap",
  "sitemap.draftsEmptyDesc":
    "When you remove a page from the active sitemap, it is preserved here as an HTML comment so you can resuscitate it anytime.",
  "sitemap.draftsBannerHtml":
    "<strong>Commented Drafts:</strong> These URLs are commented out in <code>sitemap.html</code>. They are excluded from <code>sitemap.xml</code> and site reading progression, but their HTML files remain safely on your server. Click <strong>Resuscitate</strong> to restore them into the sitemap.",
  "sitemap.resuscitateBtn": "✨ Resuscitate / Add Back",
  "sitemap.resuscitateTitle": "Restore this page back to active sitemap",
  "sitemap.unlistedEmptyTitle": "✅ All known site pages are in the sitemap",
  "sitemap.unlistedEmptyDesc": "No unlisted .html pages were discovered on the site.",
  "sitemap.unlistedBannerHtml":
    "<strong>Discovered HTML Pages:</strong> These HTML files exist on your website but are not yet included in your sitemap. Click <strong>+ Add to Sitemap</strong> to index and order them.",
  "sitemap.addUnlistedBtn": "➕ Add to Sitemap",
  "sitemap.addUnlistedTitle": "Add to active sitemap",
  "sitemap.confirmRemove":
    '⚠️ Alert: Removing "{title}" from the sitemap excludes it from search discovery and site navigation (it will be saved as a commented draft).\n\nNote: Only removing the HTML file itself safely removes the content from the website.\n\nProceed with marking this page as a draft/excluded entry?',
  "sitemap.reindexed_one":
    "✅ Reindexed {count} page from {xmlPath}. Review and click Save to write /{target}.",
  "sitemap.reindexed_other":
    "✅ Reindexed {count} pages from {xmlPath}. Review and click Save to write /{target}.",
  "sitemap.reindexFailed": "Reindex failed: {error}",
  "sitemap.saveXmlFailed": "Saved /{file}, but failed to update sitemap.xml: {error}",
  "sitemap.saveFailed": "Failed to save sitemap: {error}",
  "sitemap.loadNetworkErr": "Could not load sitemap over network ({error}).",
  "sitemap.loadFailed": "Failed to load sitemap: {error}",

  // ── Publish & Sync Modal (CfPublisherPlugin & GitPersisterPlugin) ─────────────
  "publish.title": "Publish & Sync Site",
  "publish.draftBannerHtml":
    "📝 <strong>Draft Page:</strong> Promote this draft to published (updates parent index & sitemaps) before pushing live.",
  "publish.promoteBtn": "Promote Draft & Persist Dependents",
  "publish.pendingHeading": "Pending Edits Since Last Publication",
  "publish.selectAll": "Select All",
  "publish.selectNone": "Select None",
  "publish.stageCurrent": "Stage Current Page",
  "publish.clearList": "Clear List",
  "publish.noTargetsNotice":
    "No publish targets are currently active. Connect a Master Directory (FS API) or enable CF Worker / Git Repo below to publish staged OPFS edits.",
  "publish.targetFs": "Local Folder (FS API)",
  "publish.targetFsMissing": "Local Folder (FS API — connect in Local Folder Publish panel)",
  "publish.targetCf": "CF Worker",
  "publish.targetGit": "Git Repo (1 atomic commit)",
  "publish.gitMsgLabel": "Git Commit Message (optional)",
  "publish.gitMsgPlaceholder": "WOOSH CMS batch publish",
  "publish.publishSelectedDefault": "Publish Selected",
  "publish.publishSelectedMulti": "Publish Selected ({count}) to {targets}",
  "publish.publishSelectedCfGit": "Publish Selected ({count}) to CF & Git",
  "publish.commitSelectedGit": "Commit Selected ({count}) to Git Repo",
  "publish.publishSelectedCf": "Publish Selected ({count}) to CF Worker",
  "publish.publishingFiles": "Publishing {count} file(s)...",
  "publish.diffBtn": "Diff",
  "publish.hideDiffBtn": "Hide Diff",
  "publish.discardBtn": "Discard",
  "publish.discardAllBtn": "Discard All",
  "publish.discardAllTitle": "Discard All Staged Edits?",
  "publish.discardAllDesc":
    "Discard every staged OPFS edit, uploaded asset, and deletion tombstone so preview reverts cleanly to the live server?",
  "publish.discardSuccess": 'Discarded staged OPFS override for "{path}".',
  "publish.discardAllSuccess": "All staged OPFS modifications discarded.",
  "publish.status.added": "added",
  "publish.status.modified": "modified",
  "publish.status.uploaded": "uploaded",
  "publish.status.deleted": "deleted",
  "publish.binaryDiffNote": "Binary asset ({contentType}, {size} bytes) staged in OPFS.",
  "publish.deletedDiffNote": "Page staged for deletion (OPFS preview returns 404 until published or discarded).",
  "publish.noTextChanges": "No line-level text difference detected against baseline.",
  "publish.fsPrefs": "Local Folder Prefs",
  "publish.overrideSummary": "Single File Override & Asset Upload (CF Worker)",
  "publish.currentPagePathLabel": "Current Page Target Path",
  "publish.publishSingleBtn": "Publish Current Page Only",
  "publish.uploadAssetLabel": "Upload Static or Big Asset (Auto-routed by Size)",
  "publish.uploadAssetBtn": "Upload Asset",
  "publish.listBackups": "List Backups",
  "publish.exportUrls": "Export wget -i URLs",
  "publish.keysCfPrefs": "Keys & CF Prefs",
  "publish.gitRepoPrefs": "Git Repo Prefs",
  "publish.clearConfirmTitle": "Clear Pending Checklist?",
  "publish.clearConfirmDesc": "Clear all tracked pending edits from the publication checklist?",
  "publish.emptyPending":
    "No pending edits recorded yet. Click Persist to stage edited pages & dependent artifacts in OPFS, or click Stage Current Page.",
  "publish.summaryCfMissing": "CF Worker: (enabled — endpoint missing)",
  "publish.summaryCfUrl": "CF Worker: {endpoint}",
  "publish.summaryKeyMissing":
    "Shared Auth Key: Missing — generate a keypair in Keys & CF Prefs",
  "publish.summaryKeyLocked":
    "Shared Auth Key ID: {keyId} (Encrypted & locked — unlock prompt on publish)",
  "publish.summaryKeyReady": "Shared Auth Key ID: {keyId} (ECDSA P-256 ready)",
  "publish.summaryNoRemote":
    "Publish Targets: No FS API folder connected and both CF Worker & Git Repo are disabled.",
  "publish.summaryLocalTargets": "Local Persist Targets: {targets}",
  "publish.summaryNone": "None enabled",
  "publish.removeFromPendingTitle": "Discard staged OPFS edit for {path}",
  "publish.stagedOk": 'Staged "{path}" in pending checklist.',
  "publish.stageFailed": "Stage failed: {error}",
  "publish.cleared": "Pending checklist cleared.",
  "publish.errSelectFile": "Select at least one pending file to publish.",
  "publish.errSelectTarget": "Select at least one publish target (Local Folder, CF Worker, or Git Repo).",
  "publish.unlockToPublish": "Unlock Publisher Keypair to Publish",
  "publish.unlockToPersist": "Unlock Keypair for Persist Publish",
  "publish.unlockFailed": "Unlock failed: {error}",
  "publish.abortLoad": "Publish aborted: {errors}",
  "publish.flashNoFilesLoaded": "⚠️ Could not load any selected files to publish.",
  "publish.flashBatchOk_one": "🚀 Published batch ({count} target)!",
  "publish.flashBatchOk_other": "🚀 Published batch ({count} targets)!",
  "publish.flashBatchErr": "⚠️ Publish completed with errors (see modal).",
  "publish.failedPrefix": "Failed:",
  "publish.unsettledNote": "Unsettled files remain in the checklist.",
  "publish.batchFailed": "Batch publish failed: {error}",
  "publish.singlePublished": "Published {path} ({size} bytes, tier: {tier}){backup}",
  "publish.singleBackupNote": " · Previous version backed up ({versionId})",
  "publish.singleFlash": "🚀 Published to CF Worker ({tier} tier)!",
  "publish.singleFailed": "Publish failed: {error}",
  "publish.chooseAssetErr": "Choose a file to upload first.",
  "publish.assetUploaded": "Uploaded {path} ({size} bytes, tier: {tier}){backup}",
  "publish.assetFlash": "✅ Asset uploaded to CF Worker ({tier} tier)!",
  "publish.assetFailed": "Asset upload failed: {error}",
  "publish.noBackups": "No backup versions found for {path}.",
  "publish.backupRowInfo": "{versionId} · {size} bytes · expires {date}",
  "publish.restoreBtn": "Restore",
  "publish.restored":
    "Restored {path} from backup {versionId} ({tier} tier).",
  "publish.restoredFlash": "✅ Version restored!",
  "publish.restoreFailed": "Restore failed: {error}",
  "publish.loadBackupsFailed": "Could not load backups: {error}",
  "publish.exportedUrls_one":
    "Downloaded woosh-urls.txt ({count} URL). Run: wget -i woosh-urls.txt",
  "publish.exportedUrls_other":
    "Downloaded woosh-urls.txt ({count} URLs). Run: wget -i woosh-urls.txt",
  "publish.exportFailed": "Export failed: {error}",
  "git.summaryEnabled": "Git Repo: {provider} ({target} @ {branch})",
  "git.summaryDisabled": "Git Repo: Disabled (enable in Git Worker Prefs)",
  "git.unlockToCommit": "Unlock Keypair to Commit to Git",

  // ── Asset Uploader Modal (AssetUploaderPlugin) ──────────────────────────────
  "uploader.titleUpload": "Upload Asset",
  "uploader.titleDone": "Asset Uploaded",
  "uploader.dropzoneLabel": "Select File (or drag & drop here)",
  "uploader.dirLabel": "Destination Folder",
  "uploader.nameLabel": "Filename",
  "uploader.targetsLabel": "Enabled Persistence Targets",
  "uploader.submit": "Upload Asset",
  "uploader.uploading": "Uploading...",
  "uploader.resultUriLabel": "Uploaded Asset URI",
  "uploader.copyUri": "Copy URI",
  "uploader.copied": "Copied",
  "uploader.uploadAnother": "Upload Another",
  "uploader.done": "Done",
  "uploader.copyFallbackFlash": "Select the URI field and press Ctrl/Cmd+C to copy.",
  "uploader.originBlockEditor": "Block Editor",
  "uploader.originSocial": "Social Post Composer",
  "uploader.originToolbar": "WOOSH Toolbar",
  "uploader.contextOrigin": "Origin: {source}",
  "uploader.contextFolder": "Default Folder: {folder}",
  "uploader.contextLimits": "Limits: Image {imgLimit} · CF KV {kvLimit}",
  "uploader.enterFilename": "Enter a target filename.",
  "uploader.destUri": "Destination URI:",
  "uploader.destFolder": "Destination Folder:",
  "uploader.noTargetsBoxHtml":
    `No asset upload targets are currently enabled. Enable File System API, CF Worker, or Git Worker in <a href="${CMS_CONFIG_HREF}" style="color: var(--text-link, var(--accent)); font-weight: 600;">Site Configuration</a>.`,
  "uploader.noActiveErr":
    "No active upload persistence targets available. Connect a Master Directory (File System API), enable Git Worker, or enable Cloudflare Worker API in Site Configuration.",
  "uploader.chooseFileErr": "Please choose a file to upload.",
  "uploader.selectTargetErr": "Select at least one active persistence target before uploading.",
  "uploader.unlockPrompt": "Unlock Publisher Keypair to Upload Asset",
  "uploader.unlockErr": "Keypair unlock canceled or failed.",
  "uploader.uploadFailed": "Upload failed: {details}",
  "uploader.flashOk": "Asset uploaded to {uri}",
  "uploader.flashPartial": "Asset uploaded to {uri} ({ok}/{total} targets succeeded)",
  "uploader.completeClean": "Asset uploaded cleanly and ready to reference.",
  "uploader.completePartial":
    "Uploaded with partial target failures. Review target status below.",
  "uploader.statusOk": "OK · {detail}",
  "uploader.statusErr": "Error · {detail}",
  "uploader.warn.NON_STANDARD_EXTENSION.title": "Non-standard file extension ({ext})",
  "uploader.warn.NON_STANDARD_EXTENSION.detail":
    "This extension is not among traditional web markup or media types and may be served as application/octet-stream or face MIME-type issues on static hosts.",
  "uploader.warn.IMAGE_TOO_LARGE.title": "Large image ({size} > 5.00 MiB)",
  "uploader.warn.IMAGE_TOO_LARGE.detail":
    "Image files larger than 5 MiB can slow down page loads and exceed typical static image optimization budgets.",
  "uploader.warn.CF_KV_LIMIT_EXCEEDED.title": "Exceeds Cloudflare KV limit ({size} > 25.00 MiB)",
  "uploader.warn.CF_KV_LIMIT_EXCEEDED.detail":
    "This file exceeds Cloudflare Workers KV's 25 MiB per-value ceiling; upload may require chunking or fail on external limits.",

  // ── Keypair Unlock Modal (cfWorkerAuth) ─────────────────────────────────────
  "auth.enterPasswordTitle": "Enter Password",
  "auth.unlockTitle": "Unlock Publisher Keypair",
  "auth.unlockHint":
    'Enter the password to unlock keypair "{keyId}" in memory for this session.',
  "auth.unlockConfirm": "Unlock Keypair",
  "auth.confirm": "Confirm",
  "auth.passwordPlaceholder": "Enter password...",
  "auth.confirmPlaceholder": "Confirm password...",
  "auth.required": "Password is required.",
  "auth.mismatch": "Passwords do not match.",
  "auth.invalid": "Invalid password.",
  "auth.verifyFailed": "Verification failed.",

  // ── Site Configuration Language Selector (config.html) ──────────────────────
  "config.lang.heading": "CMS Interface Language",
  "config.lang.desc":
    "Choose the language used by the WOOSH CMS toolbar, Social Mode composer, and Social CMS dialogs. Auto detects an Italian browser automatically.",
  "config.lang.autoTitle": "Auto (Browser)",
  "config.lang.autoDesc":
    "Use Italian automatically when your browser prefers Italian; otherwise English.",
  "config.lang.enTitle": "English",
  "config.lang.enDesc": "Always display the CMS authoring interface in English.",
  "config.lang.itTitle": "Italiano (Social Mode)",
  "config.lang.itDesc":
    "Display the CMS toolbar, Social post composer, and Social dialogs in Italian.",
  "config.lang.statusFixed": "Active CMS language: {lang}",
  "config.lang.statusAuto": "Active CMS language: {lang} (auto-detected from browser)",
  "config.lang.saved": "CMS interface language set to {lang}.",
  "config.lang.nameEn": "English",
  "config.lang.nameIt": "Italiano",

  // ── Site Configuration Default Save Status (config.html) ────────────────────
  "config.publishMode.heading": "Default Save Status (Skip Draft Workflow)",
  "config.publishMode.toggleLabelHtml":
    "Save new pages and Persist edits directly as <code>published</code> instead of <code>draft</code>",
  "config.publishMode.ariaLabel": "Save as published instead of draft",
  "config.publishMode.statusDraft":
    "Draft workflow is ON — newly created pages start as drafts (excluded from sitemaps & indexers) until promoted in Publish.",
  "config.publishMode.statusPublished":
    "Save as Published is ON — new pages and Persist edits mark pages published and update sitemaps & indexers right away.",
  "config.publishMode.savedDraft":
    "Draft workflow restored — new pages will be saved as drafts until promoted.",
  "config.publishMode.savedPublished":
    "Save as Published enabled — new pages and Persist edits will save as published and update sitemaps immediately.",
};

const IT_MESSAGES = {
  "common.close": "Chiudi",
  "common.cancel": "Annulla",

  // ── Toolbar & Flashes (WooshEngine) ─────────────────────────────────────────
  "toolbar.edit.label": "Modifica",
  "toolbar.edit.title": "Attiva/disattiva modalità modifica",
  "toolbar.import.label": "Importa",
  "toolbar.import.title": "Importa documento HTML",
  "toolbar.sitemap.label": "Mappa",
  "toolbar.sitemap.title": "Mappa del sito e ordine pagine",
  "toolbar.undo.label": "Annulla",
  "toolbar.undo.title": "Annulla (Ctrl+Z)",
  "toolbar.redo.label": "Ripristina",
  "toolbar.redo.title": "Ripristina (Ctrl+Y)",
  "toolbar.snap.label": "Istantanea",
  "toolbar.snap.title": "Salva istantanea/versione",
  "toolbar.save.label": "Salva",
  "toolbar.save.title": "Salva pagina e file collegati (Ctrl+S)",
  "toolbar.draft.label": "Bozza",
  "toolbar.draft.title":
    "Pagina bozza: esclusa da mappa e indici. Clicca per aprire Pubblica e promuoverla.",
  "toolbar.publish.label": "Pubblica",
  "toolbar.publish.title": "Rivedi modifiche in sospeso e pubblica",
  "toolbar.publish.draftTitle": "Pagina bozza: promuovi la bozza o pubblica in blocco",
  "toolbar.download.label": "Scarica",
  "toolbar.download.title": "Scarica file HTML",
  "toolbar.clone.label": "Nuova pagina",
  "toolbar.clone.title": "Crea nuova pagina",
  "toolbar.delete.label": "Elimina",
  "toolbar.delete.title": "Elimina questa pagina",
  "toolbar.config.label": "Config",
  "toolbar.config.title": "Apri configurazione sito",
  "toolbar.ai.label": "AI",
  "toolbar.ai.title": "Assistente AI pagina (Gemini e Anthropic)",
  "toolbar.plugins.label": "Plugin",
  "toolbar.plugins.title": "Apri Gestore Plugin e Catalogo",
  "toolbar.sri.label": "SRI",
  "toolbar.sri.title": "Generatore SRI e URI esterni",
  "toolbar.toggle.hide": "Nascondi",
  "toolbar.toggle.show": "Mostra",
  "toolbar.toggle.hideTitle": "Clicca per nascondere la barra · Tieni premuto per spostare",
  "toolbar.toggle.showTitle": "Clicca per mostrare la barra · Tieni premuto per spostare",
  "toolbar.toggle.hideAria": "Nascondi barra (clic) o sposta barra (tieni premuto)",
  "toolbar.toggle.showAria": "Mostra barra (clic) o sposta barra (tieni premuto)",
  "toolbar.uploadDisabled":
    "Caricamento disabilitato: collega una cartella File System API, abilita Git Worker o configura Cloudflare Worker API (OPFS è disabilitato)",
  "toolbar.uploadTitle": "Carica risorsa in {dir} ({targets})",
  "toolbar.install.label": "Installa App",
  "toolbar.install.title": "Installa l'editor WOOSH CMS come PWA offline",
  "toolbar.offline": "Offline",
  "toolbar.staged.title": "Visualizza diff OPFS o annulla modifiche locali",
  "toolbar.staged.heading": "Modifiche OPFS in sospeso",
  "toolbar.staged.empty": "Nessuna modifica locale OPFS in sospeso.",
  "flash.noBlockEditor":
    '⚠️ Nessun tag <block-editor> trovato in questa pagina. La modifica richiede un contenitore <block-editor id="woosh-editable-content">.',
  "flash.multipleBlockEditors":
    "⚠️ Attenzione: trovati {count} tag <block-editor> in questa pagina. È supportato un solo contenitore <block-editor> per pagina.",
  "flash.socialEditOn": "Modalità modifica Social ATTIVA",
  "flash.editOn": "Modalità modifica ATTIVA — clicca un blocco per modificarlo",
  "flash.editOff": "Modalità modifica DISATTIVATA",
  "flash.lifecycleWarn":
    "⚠️ {count} attività dei componenti hanno generato avvisi o timeout durante {phase} (vedi console).",
  "flash.persistWarn": "⚠️ Salvato con {count} avvisi dei componenti: {details}",
  "flash.persistCfGit":
    "✅ Salvato, pubblicato su CF Worker e caricato {count} file su Git!",
  "flash.persistGit": "✅ Salvato e caricato {count} file su Git ({branch})!",
  "flash.persistCf": "✅ Salvato ({targets}) e pubblicato su CF Worker (livello {tier})!",
  "flash.persistDir":
    "✅ Salvato direttamente nella cartella del sito e in {targets}! Mappa e feed aggiornati.",
  "flash.persistLocal": "✅ Salvato ({targets})! Mappa e feed aggiornati.",
  "flash.persistFailed": "Salvataggio non riuscito: {error}",
  "flash.draftWarn": "⚠️ Bozza promossa con {count} avvisi dei componenti (vedi console).",
  "flash.draftCfGit":
    "🚀 Bozza promossa, pubblicata su CF Worker e {count} file caricati su Git!",
  "flash.draftGit": "🚀 Bozza promossa e {count} file caricati su Git!",
  "flash.draftCf": "🚀 Bozza promossa e pubblicata su CF Worker!",
  "flash.draftLocal":
    "🚀 Bozza promossa! Indice genitore, mappa del sito e feed salvati e messi in coda.",
  "flash.draftFailed": "Promozione bozza non riuscita: {error}",
  "flash.draftPublishPluginDisabled":
    "⚠️ Abilita il plugin Pubblica in Plugin per aprire la finestra Pubblica, oppure modifica woosh-status in Meta/Head.",
  "flash.localConfigMissing":
    "⚠️ Pagina di configurazione locale non trovata in {path} su questo dominio. Aggiungi localmente le pagine HTML di configurazione CMS per modificare le impostazioni del sito.",
  "flash.localStore": "archivio locale",

  // ── Social Post Composer (BlockEditor) ──────────────────────────────────────
  "social.ariaLabel": "Compositore post Social",
  "social.title": "Post Social",
  "social.subtitle": "Post singolo <pre> · i metadati si aggiornano automaticamente in <head>",
  "social.doneBtn": "Fine modifica",
  "social.meta.heading": "Metadati di base (<head>)",
  "social.meta.resetBtn": "Compila dal post",
  "social.meta.titleLabel": "Titolo",
  "social.meta.titlePlaceholder": "Compilato dalla prima riga del post...",
  "social.meta.descLabel": "Descrizione",
  "social.meta.descPlaceholder": "Compilata dal contenuto del post...",
  "social.meta.authorLabel": "Autore",
  "social.meta.authorPlaceholder": "Compilato dalla configurazione del sito...",
  "social.meta.dateLabel": "Data",
  "social.meta.breadcrumbLabel": "BreadcrumbList (JSON-LD)",
  "social.meta.breadcrumbSyncBtn": 'Sincronizza da rel="up"',
  "social.meta.breadcrumbEmpty": 'Nessuna BreadcrumbList ancora — clicca Sincronizza da rel="up".',
  "social.top.heading": "Immagine principale (Max 1)",
  "social.top.uploadBtn": "Carica immagine",
  "social.top.urlPlaceholder": "URL immagine o /percorso/immagine.jpg",
  "social.top.urlAria": "URL immagine principale",
  "social.top.setBtn": "Imposta",
  "social.top.uploadHint":
    "Nessuna destinazione di caricamento attiva. Collega una cartella principale, Git Worker o Cloudflare Worker nelle Impostazioni CMS per caricare file, oppure incolla un URL qui sopra.",
  "social.top.altLabel": "Testo alternativo (alt)",
  "social.top.altPlaceholder": "Descrivi questa immagine...",
  "social.top.removeBtn": "Rimuovi immagine principale",
  "social.body.heading": "Contenuto del post (<pre>)",
  "social.body.placeholder": "Scrivi il tuo post... Premi Invio per andare a capo.",
  "social.body.hint":
    "Premi Invio per andare a capo. I metadati si aggiornano automaticamente mentre scrivi.",
  "social.attach.heading": "Allegati in fondo",
  "social.attach.uploadBtn": "Carica e allega",
  "social.attach.urlPlaceholder":
    "URL allegato (le immagini vengono mostrate nel post, i file come link)",
  "social.attach.urlAria": "URL allegato",
  "social.attach.labelPlaceholder": "Testo alt / etichetta link (opzionale)",
  "social.attach.labelAria": "Etichetta allegato",
  "social.attach.addBtn": "Allega",
  "social.attach.imagesLabel": "Immagini nel post",
  "social.attach.filesLabel": "File allegati",
  "social.attach.imgAltPlaceholder": "Testo alternativo immagine...",
  "social.attach.imgAltAria": "Testo alternativo per immagine {num}",
  "social.attach.fileLabelPlaceholder": "Etichetta del link...",
  "social.attach.fileLabelAria": "Etichetta per file allegato {num}",
  "social.attach.removeBtn": "Rimuovi",

  // ── Page Actions Modals (PageActionsPlugin) ─────────────────────────────────
  "pageActions.loadPageBtn": "🚀 Apri pagina",
  "pageActions.currentPageSuffix": "{message} (Pagina corrente)",
  "pageActions.clone.title": "Crea nuova pagina",
  "pageActions.clone.pathLabel": "Percorso / Nome file",
  "pageActions.clone.pathPlaceholder": "es. /articoli/nuovo-post o nuovo-post.html",
  "pageActions.clone.relupLabelHtml": 'Link genitore (<code>link rel="up"</code>)',
  "pageActions.clone.relupSibling": "Uguale alla pagina corrente (stesso livello)",
  "pageActions.clone.relupChild": "Pagina corrente (sottopagina)",
  "pageActions.clone.relupNone": "Nessuno (imposta manualmente in seguito)",
  "pageActions.clone.confirm": "Crea pagina bozza",
  "pageActions.clone.confirmPublished": "Crea pagina pubblicata",
  "pageActions.clone.modeHintDraft":
    "Flusso: la nuova pagina verrà salvata come bozza (esclusa da mappa e indici finché non viene promossa).",
  "pageActions.clone.modeHintPublished":
    "Flusso: Salva come pubblicata attivo — la nuova pagina sarà pubblicata e indicizzata subito.",
  "pageActions.clone.targetHint": "File di destinazione: {path}",
  "pageActions.clone.relupWillSet": 'Imposterà: <link rel="up" href="{href}"{titleAttr}>',
  "pageActions.clone.relupWarnNone":
    'Nessun <link rel="up"> verrà impostato. Ricorda di aggiungerlo manualmente affinché breadcrumb e mappa del sito conoscano la pagina genitore.',
  "pageActions.clone.relupWarnMissing":
    'La pagina corrente non ha <link rel="up">, quindi non verrà impostato nella nuova pagina. Potrai aggiungerlo in seguito.',
  "pageActions.clone.invalidPath": "Percorso pagina non valido.",
  "pageActions.clone.manualUpNoneReminder":
    ' — ⚠️ Ricorda di impostare manualmente link[rel="up"]!',
  "pageActions.clone.manualUpMissingReminder": ' — ⚠️ Nessun link[rel="up"] impostato.',
  "pageActions.clone.breadcrumbWarnCurrentMissing":
    "La pagina corrente non ha una BreadcrumbList JSON-LD, quindi quella della nuova sottopagina è rimasta vuota.",
  "pageActions.clone.createdLoadable": "🚀 Pagina bozza creata: {path}{reminder}",
  "pageActions.clone.createdStaged":
    "📥 Pagina bozza salvata ({targets}) e preparata per la pubblicazione: {path}{reminder}",
  "pageActions.clone.createdPublishedLoadable":
    "🚀 Pagina pubblicata creata e indicizzata: {path}{reminder}",
  "pageActions.clone.createdPublishedStaged":
    "📥 Pagina pubblicata salvata ({targets}) e indicizzata per la pubblicazione: {path}{reminder}",
  "pageActions.clone.failed": "Creazione pagina non riuscita: {error}",
  "pageActions.snap.title": "Salva istantanea versione",
  "pageActions.snap.label": "Etichetta istantanea",
  "pageActions.snap.placeholder": "Etichetta versione",
  "pageActions.snap.defaultPrefix": "Versione",
  "pageActions.snap.confirm": "Salva istantanea",
  "pageActions.snap.noEditor": "Nessun <block-editor> trovato per salvare l'istantanea.",
  "pageActions.snap.saved": '📸 Istantanea salvata: "{label}"',
  "pageActions.delete.title": "Prepara eliminazione pagina in OPFS",
  "pageActions.delete.prompt":
    'Vuoi preparare l\'eliminazione di "{name}"? Nell\'anteprima OPFS locale restituirà 404 finché non pubblichi o annulli la modifica.',
  "pageActions.delete.confirm": "Prepara eliminazione",
  "pageActions.delete.marked": '✅ Eliminazione preparata in OPFS per "{name}" (anteprima 404 attiva).',
  "pageActions.delete.failed": "Eliminazione non riuscita: {error}",
  "pageActions.socialImport.title": "Sostituisci contenuto con importazione",
  "pageActions.socialImport.bodyHtml":
    "L'importazione di un file HTML <strong>sostituirà l'intero contenuto</strong> di questo post (testo, immagine principale e allegati) con il documento importato. Se necessario potrai annullare subito dopo.",
  "pageActions.socialImport.confirm": "Procedi e scegli file",
  "pageActions.import.warn": "⚠️ HTML importato con {count} avvisi (vedi console).",
  "pageActions.import.ok": "✅ Documento HTML importato e ripulito.",
  "pageActions.import.failed": "Importazione non riuscita: {error}",
  "pageActions.download.warn": "⚠️ Scaricato {filename} con {count} avvisi dei componenti.",
  "pageActions.download.ok": "📥 Scaricato: {filename}",
  "pageActions.download.failed": "Download non riuscito: {error}",

  // ── Sitemap Editor (SitemapEditor) ──────────────────────────────────────────
  "sitemap.titleDesktop": "Ordine pagine e mappa del sito",
  "sitemap.titleMobile": "Ordine mappa sito",
  "sitemap.infoBtnTitle": "Mostra informazioni",
  "sitemap.infoBtnAria": "Mostra/nascondi informazioni",
  "sitemap.infoBannerHtml":
    "<strong>Ordine delle pagine:</strong> La sequenza di lettura e i collegamenti Precedente/Successivo vengono ricavati direttamente dalla posizione nella mappa. Rimuovere una pagina la salva come bozza commentata.",
  "sitemap.tab.foldersDesktop": "Cartelle e gerarchia",
  "sitemap.tab.foldersMobile": "Cartelle",
  "sitemap.tab.sequenceDesktop": "Sequenza lineare (Prec/Succ)",
  "sitemap.tab.sequenceMobile": "Sequenza",
  "sitemap.tab.draftsDesktop": "Bozze (commentate)",
  "sitemap.tab.draftsMobile": "Bozze",
  "sitemap.tab.unlistedDesktop": "Pagine non elencate",
  "sitemap.tab.unlistedMobile": "Non elencate",
  "sitemap.loading": "⏳ Caricamento della mappa del sito...",
  "sitemap.sourcePrefix": "Origine:",
  "sitemap.reindexDesktop": "Reindicizza da XML",
  "sitemap.reindexMobile": "Reindicizza",
  "sitemap.reindexTitle": "Ricostruisci ordine e metadati di sitemap.html da sitemap.xml",
  "sitemap.saveDesktop": "Salva ordine mappa",
  "sitemap.saveMobile": "Salva",
  "sitemap.saving": "⏳ Salvataggio...",
  "sitemap.saved": "✅ Salvato!",
  "sitemap.rootFolder": "Radice ( / )",
  "sitemap.pageCount_one": "{count} pagina",
  "sitemap.pageCount_other": "{count} pagine",
  "sitemap.emptyFoldersHtml":
    "Nessuna pagina attiva trovata nella mappa. Puoi ricostruire da <code>sitemap.xml</code> o controllare le schede Pagine non elencate / Bozze.",
  "sitemap.emptyReindexBtn": "🔄 Reindicizza da sitemap.xml",
  "sitemap.moveFolderUpDesktop": "Sposta cartella su",
  "sitemap.moveFolderDownDesktop": "Sposta cartella giù",
  "sitemap.moveFolderMobile": "Cartella",
  "sitemap.moveFolderUpTitle": "Sposta l'intera cartella prima della precedente",
  "sitemap.moveFolderDownTitle": "Sposta l'intera cartella dopo la successiva",
  "sitemap.priorityBadge": "Priorità: {val}",
  "sitemap.moveUpTitle": "Sposta pagina su",
  "sitemap.moveDownTitle": "Sposta pagina giù",
  "sitemap.removeBtn": "🗑️ Rimuovi",
  "sitemap.removeTitle": "Escludi dalla mappa (conserva come bozza)",
  "sitemap.emptySeq": "Nessuna pagina attiva nella mappa del sito.",
  "sitemap.seqNote":
    "L'ordine qui sotto determina la sequenza esatta Precedente e Successivo sul tuo sito. La pagina #1 è la prima, la #2 viene dopo e così via:",
  "sitemap.prevLabel": "Prec:",
  "sitemap.nextLabel": "Succ:",
  "sitemap.noneFirst": "(Nessuna - Prima pagina)",
  "sitemap.noneLast": "(Nessuna - Ultima pagina)",
  "sitemap.moveSeqUpTitle": "Sposta su nella sequenza",
  "sitemap.moveSeqDownTitle": "Sposta giù nella sequenza",
  "sitemap.draftsEmptyTitle": "✨ Nessuna pagina bozza nella mappa",
  "sitemap.draftsEmptyDesc":
    "Quando rimuovi una pagina dalla mappa attiva, viene conservata qui come commento HTML per poterla ripristinare in qualsiasi momento.",
  "sitemap.draftsBannerHtml":
    "<strong>Bozze commentate:</strong> Questi URL sono commentati in <code>sitemap.html</code>. Sono esclusi da <code>sitemap.xml</code> e dalla sequenza di lettura, ma i rispettivi file HTML restano sul server. Clicca <strong>Ripristina</strong> per reinserirli nella mappa.",
  "sitemap.resuscitateBtn": "✨ Ripristina / Reinserisci",
  "sitemap.resuscitateTitle": "Ripristina questa pagina nella mappa attiva",
  "sitemap.unlistedEmptyTitle": "✅ Tutte le pagine note sono nella mappa",
  "sitemap.unlistedEmptyDesc": "Nessuna pagina .html non elencata trovata sul sito.",
  "sitemap.unlistedBannerHtml":
    "<strong>Pagine HTML rilevate:</strong> Questi file HTML esistono sul tuo sito ma non sono ancora inclusi nella mappa. Clicca <strong>➕ Aggiungi alla mappa</strong> per indicizzarli e ordinarli.",
  "sitemap.addUnlistedBtn": "➕ Aggiungi alla mappa",
  "sitemap.addUnlistedTitle": "Aggiungi alla mappa attiva",
  "sitemap.confirmRemove":
    '⚠️ Attenzione: rimuovere "{title}" dalla mappa la esclude dalla ricerca e dalla navigazione del sito (verrà salvata come bozza commentata).\n\nNota: solo rimuovendo il file HTML il contenuto viene eliminato dal sito.\n\nVuoi procedere spostando questa pagina tra le bozze?',
  "sitemap.reindexed_one":
    "✅ Reindicizzata {count} pagina da {xmlPath}. Controlla e clicca Salva per scrivere /{target}.",
  "sitemap.reindexed_other":
    "✅ Reindicizzate {count} pagine da {xmlPath}. Controlla e clicca Salva per scrivere /{target}.",
  "sitemap.reindexFailed": "Reindicizzazione non riuscita: {error}",
  "sitemap.saveXmlFailed": "/{file} salvato, ma aggiornamento di sitemap.xml non riuscito: {error}",
  "sitemap.saveFailed": "Salvataggio mappa non riuscito: {error}",
  "sitemap.loadNetworkErr": "Impossibile caricare la mappa dalla rete ({error}).",
  "sitemap.loadFailed": "Caricamento mappa non riuscito: {error}",

  // ── Publish & Sync Modal (CfPublisherPlugin & GitPersisterPlugin) ─────────────
  "publish.title": "Pubblica e sincronizza sito",
  "publish.draftBannerHtml":
    "📝 <strong>Pagina bozza:</strong> Promuovi questa bozza a pubblicata (aggiorna indice genitore e mappe) prima di pubblicare online.",
  "publish.promoteBtn": "Promuovi bozza e salva collegati",
  "publish.pendingHeading": "Modifiche in sospeso dall'ultima pubblicazione",
  "publish.selectAll": "Seleziona tutto",
  "publish.selectNone": "Deseleziona tutto",
  "publish.stageCurrent": "Prepara pagina corrente",
  "publish.clearList": "Svuota elenco",
  "publish.noTargetsNotice":
    "Nessuna destinazione di pubblicazione attiva. Collega una cartella locale (FS API) o abilita CF Worker / Repository Git qui sotto per pubblicare le modifiche OPFS.",
  "publish.targetFs": "Cartella locale (FS API)",
  "publish.targetFsMissing": "Cartella locale (FS API — collega nel pannello Cartella locale)",
  "publish.targetCf": "CF Worker",
  "publish.targetGit": "Repository Git (1 commit atomico)",
  "publish.gitMsgLabel": "Messaggio commit Git (opzionale)",
  "publish.gitMsgPlaceholder": "Pubblicazione batch WOOSH CMS",
  "publish.publishSelectedDefault": "Pubblica selezionati",
  "publish.publishSelectedMulti": "Pubblica selezionati ({count}) su {targets}",
  "publish.publishSelectedCfGit": "Pubblica selezionati ({count}) su CF e Git",
  "publish.commitSelectedGit": "Esegui commit ({count}) su Repository Git",
  "publish.publishSelectedCf": "Pubblica selezionati ({count}) su CF Worker",
  "publish.publishingFiles": "Pubblicazione di {count} file...",
  "publish.diffBtn": "Diff",
  "publish.hideDiffBtn": "Nascondi Diff",
  "publish.discardBtn": "Scarta",
  "publish.discardAllBtn": "Scarta tutto",
  "publish.discardAllTitle": "Scartare tutte le modifiche OPFS?",
  "publish.discardAllDesc":
    "Vuoi scartare tutte le modifiche, le risorse caricate e le eliminazioni in OPFS tornando ai file dal vivo?",
  "publish.discardSuccess": 'Modifica OPFS scartata per "{path}".',
  "publish.discardAllSuccess": "Tutte le modifiche OPFS in sospeso sono state scartate.",
  "publish.status.added": "aggiunto",
  "publish.status.modified": "modificato",
  "publish.status.uploaded": "caricato",
  "publish.status.deleted": "eliminato",
  "publish.binaryDiffNote": "Risorsa binaria ({contentType}, {size} byte) salvata in OPFS.",
  "publish.deletedDiffNote": "Pagina preparata per l'eliminazione (anteprima OPFS 404 finché non pubblichi o scarti).",
  "publish.noTextChanges": "Nessuna differenza di riga rilevata rispetto al file originale.",
  "publish.fsPrefs": "Pref. Cartella locale",
  "publish.overrideSummary": "Sovrascrittura file singolo e caricamento risorse (CF Worker)",
  "publish.currentPagePathLabel": "Percorso pagina corrente",
  "publish.publishSingleBtn": "Pubblica solo pagina corrente",
  "publish.uploadAssetLabel": "Carica risorsa statica o file grande (instradamento automatico)",
  "publish.uploadAssetBtn": "Carica risorsa",
  "publish.listBackups": "Elenca backup",
  "publish.exportUrls": "Esporta URL wget -i",
  "publish.keysCfPrefs": "Chiavi e Pref. CF",
  "publish.gitRepoPrefs": "Pref. Repository Git",
  "publish.clearConfirmTitle": "Svuotare l'elenco in sospeso?",
  "publish.clearConfirmDesc":
    "Rimuovere tutte le modifiche tracciate dall'elenco di pubblicazione?",
  "publish.emptyPending":
    "Nessuna modifica in sospeso registrata. Clicca Salva per preparare le modifiche in OPFS, oppure Prepara pagina corrente.",
  "publish.summaryCfMissing": "CF Worker: (abilitato — endpoint mancante)",
  "publish.summaryCfUrl": "CF Worker: {endpoint}",
  "publish.summaryKeyMissing":
    "Chiave di firma condivisa: mancante — genera una coppia di chiavi in Chiavi e Pref. CF",
  "publish.summaryKeyLocked":
    "ID chiave condivisa: {keyId} (cifrata e bloccata — sblocco richiesto alla pubblicazione)",
  "publish.summaryKeyReady": "ID chiave condivisa: {keyId} (ECDSA P-256 pronta)",
  "publish.summaryNoRemote":
    "Destinazioni: nessuna cartella FS API collegata e CF Worker / Git disabilitati.",
  "publish.summaryLocalTargets": "Destinazioni di salvataggio locale: {targets}",
  "publish.summaryNone": "Nessuna attiva",
  "publish.removeFromPendingTitle": "Scarta modifica OPFS per {path}",
  "publish.stagedOk": '"{path}" aggiunto all\'elenco di pubblicazione.',
  "publish.stageFailed": "Preparazione non riuscita: {error}",
  "publish.cleared": "Elenco di pubblicazione svuotato.",
  "publish.errSelectFile": "Seleziona almeno un file in sospeso da pubblicare.",
  "publish.errSelectTarget":
    "Seleziona almeno una destinazione di pubblicazione (Cartella locale, CF Worker o Repository Git).",
  "publish.unlockToPublish": "Sblocca chiave di pubblicazione per pubblicare",
  "publish.unlockToPersist": "Sblocca chiave per pubblicare al salvataggio",
  "publish.unlockFailed": "Sblocco non riuscito: {error}",
  "publish.abortLoad": "Pubblicazione annullata: {errors}",
  "publish.flashNoFilesLoaded": "⚠️ Impossibile caricare i file selezionati da pubblicare.",
  "publish.flashBatchOk_one": "🚀 Pubblicazione batch completata ({count} destinazione)!",
  "publish.flashBatchOk_other": "🚀 Pubblicazione batch completata ({count} destinazioni)!",
  "publish.flashBatchErr": "⚠️ Pubblicazione completata con errori (vedi finestra).",
  "publish.failedPrefix": "Errori:",
  "publish.unsettledNote": "I file non completati restano nell'elenco.",
  "publish.batchFailed": "Pubblicazione batch non riuscita: {error}",
  "publish.singlePublished": "Pubblicato {path} ({size} byte, livello: {tier}){backup}",
  "publish.singleBackupNote": " · Versione precedente salvata ({versionId})",
  "publish.singleFlash": "🚀 Pubblicato su CF Worker (livello {tier})!",
  "publish.singleFailed": "Pubblicazione non riuscita: {error}",
  "publish.chooseAssetErr": "Scegli prima un file da caricare.",
  "publish.assetUploaded": "Caricato {path} ({size} byte, livello: {tier}){backup}",
  "publish.assetFlash": "✅ Risorsa caricata su CF Worker (livello {tier})!",
  "publish.assetFailed": "Caricamento risorsa non riuscito: {error}",
  "publish.noBackups": "Nessuna versione di backup trovata per {path}.",
  "publish.backupRowInfo": "{versionId} · {size} byte · scade {date}",
  "publish.restoreBtn": "Ripristina",
  "publish.restored": "Ripristinato {path} dal backup {versionId} (livello {tier}).",
  "publish.restoredFlash": "✅ Versione ripristinata!",
  "publish.restoreFailed": "Ripristino non riuscito: {error}",
  "publish.loadBackupsFailed": "Impossibile caricare i backup: {error}",
  "publish.exportedUrls_one":
    "Scaricato woosh-urls.txt ({count} URL). Esegui: wget -i woosh-urls.txt",
  "publish.exportedUrls_other":
    "Scaricato woosh-urls.txt ({count} URL). Esegui: wget -i woosh-urls.txt",
  "publish.exportFailed": "Esportazione non riuscita: {error}",
  "git.summaryEnabled": "Repository Git: {provider} ({target} @ {branch})",
  "git.summaryDisabled": "Repository Git: disabilitato (abilita in Pref. Repository Git)",
  "git.unlockToCommit": "Sblocca chiave per eseguire commit su Git",

  // ── Asset Uploader Modal (AssetUploaderPlugin) ──────────────────────────────
  "uploader.titleUpload": "Carica risorsa",
  "uploader.titleDone": "Risorsa caricata",
  "uploader.dropzoneLabel": "Seleziona file (o trascina qui)",
  "uploader.dirLabel": "Cartella di destinazione",
  "uploader.nameLabel": "Nome file",
  "uploader.targetsLabel": "Destinazioni di salvataggio attive",
  "uploader.submit": "Carica risorsa",
  "uploader.uploading": "Caricamento...",
  "uploader.resultUriLabel": "URI risorsa caricata",
  "uploader.copyUri": "Copia URI",
  "uploader.copied": "Copiato",
  "uploader.uploadAnother": "Carica un altro",
  "uploader.done": "Fine",
  "uploader.copyFallbackFlash": "Seleziona il campo URI e premi Ctrl/Cmd+C per copiarlo.",
  "uploader.originBlockEditor": "Editor blocchi",
  "uploader.originSocial": "Compositore post Social",
  "uploader.originToolbar": "Barra WOOSH",
  "uploader.contextOrigin": "Origine: {source}",
  "uploader.contextFolder": "Cartella predefinita: {folder}",
  "uploader.contextLimits": "Limiti: Immagine {imgLimit} · CF KV {kvLimit}",
  "uploader.enterFilename": "Inserisci un nome file di destinazione.",
  "uploader.destUri": "URI di destinazione:",
  "uploader.destFolder": "Cartella di destinazione:",
  "uploader.noTargetsBoxHtml":
    `Nessuna destinazione di caricamento è attiva. Abilita File System API, CF Worker o Git Worker nella <a href="${CMS_CONFIG_HREF}" style="color: var(--text-link, var(--accent)); font-weight: 600;">Configurazione sito</a>.`,
  "uploader.noActiveErr":
    "Nessuna destinazione attiva disponibile per il caricamento. Collega una cartella principale (File System API), abilita Git Worker o Cloudflare Worker API nella Configurazione sito.",
  "uploader.chooseFileErr": "Seleziona un file da caricare.",
  "uploader.selectTargetErr":
    "Seleziona almeno una destinazione attiva prima di caricare.",
  "uploader.unlockPrompt": "Sblocca chiave di pubblicazione per caricare la risorsa",
  "uploader.unlockErr": "Sblocco chiave annullato o non riuscito.",
  "uploader.uploadFailed": "Caricamento non riuscito: {details}",
  "uploader.flashOk": "Risorsa caricata in {uri}",
  "uploader.flashPartial": "Risorsa caricata in {uri} ({ok}/{total} destinazioni riuscite)",
  "uploader.completeClean": "Risorsa caricata correttamente e pronta per essere usata.",
  "uploader.completePartial":
    "Caricata con errori parziali su alcune destinazioni. Verifica lo stato qui sotto.",
  "uploader.statusOk": "OK · {detail}",
  "uploader.statusErr": "Errore · {detail}",
  "uploader.warn.NON_STANDARD_EXTENSION.title": "Estensione file non standard ({ext})",
  "uploader.warn.NON_STANDARD_EXTENSION.detail":
    "Questa estensione non rientra nei tipi web o multimediali tradizionali e potrebbe essere servita come application/octet-stream o avere problemi MIME sugli host statici.",
  "uploader.warn.IMAGE_TOO_LARGE.title": "Immagine grande ({size} > 5.00 MiB)",
  "uploader.warn.IMAGE_TOO_LARGE.detail":
    "Immagini superiori a 5 MiB possono rallentare il caricamento della pagina e superare le soglie tipiche di ottimizzazione.",
  "uploader.warn.CF_KV_LIMIT_EXCEEDED.title": "Supera il limite Cloudflare KV ({size} > 25.00 MiB)",
  "uploader.warn.CF_KV_LIMIT_EXCEEDED.detail":
    "Questo file supera il limite di 25 MiB per singolo valore su Cloudflare Workers KV; il caricamento potrebbe fallire.",

  // ── Keypair Unlock Modal (cfWorkerAuth) ─────────────────────────────────────
  "auth.enterPasswordTitle": "Inserisci password",
  "auth.unlockTitle": "Sblocca chiave di pubblicazione",
  "auth.unlockHint":
    'Inserisci la password per sbloccare in memoria la chiave "{keyId}" per questa sessione.',
  "auth.unlockConfirm": "Sblocca chiave",
  "auth.confirm": "Conferma",
  "auth.passwordPlaceholder": "Inserisci password...",
  "auth.confirmPlaceholder": "Conferma password...",
  "auth.required": "La password è obbligatoria.",
  "auth.mismatch": "Le password non corrispondono.",
  "auth.invalid": "Password non valida.",
  "auth.verifyFailed": "Verifica non riuscita.",

  // ── Site Configuration Language Selector (config.html) ──────────────────────
  "config.lang.heading": "Lingua interfaccia CMS",
  "config.lang.desc":
    "Scegli la lingua usata dalla barra WOOSH CMS, dal compositore in modalità Social e dalle finestre collegate. Auto rileva automaticamente i browser in italiano.",
  "config.lang.autoTitle": "Auto (Browser)",
  "config.lang.autoDesc":
    "Usa automaticamente l'italiano quando il browser preferisce l'italiano; altrimenti inglese.",
  "config.lang.enTitle": "English",
  "config.lang.enDesc": "Mostra sempre l'interfaccia di modifica CMS in inglese.",
  "config.lang.itTitle": "Italiano (Modalità Social)",
  "config.lang.itDesc":
    "Mostra barra CMS, compositore post Social e finestre Social in italiano.",
  "config.lang.statusFixed": "Lingua CMS attiva: {lang}",
  "config.lang.statusAuto": "Lingua CMS attiva: {lang} (rilevata automaticamente dal browser)",
  "config.lang.saved": "Lingua interfaccia CMS impostata su {lang}.",
  "config.lang.nameEn": "Inglese",
  "config.lang.nameIt": "Italiano",

  // ── Site Configuration Default Save Status (config.html) ────────────────────
  "config.publishMode.heading": "Stato predefinito al salvataggio (Salta flusso bozze)",
  "config.publishMode.toggleLabelHtml":
    "Salva nuove pagine e modifiche direttamente come <code>published</code> invece di <code>draft</code>",
  "config.publishMode.ariaLabel": "Salva come pubblicata invece che bozza",
  "config.publishMode.statusDraft":
    "Flusso bozze ATTIVO — le nuove pagine iniziano come bozze (escluse da mappa e indici) finché non vengono promosse in Pubblica.",
  "config.publishMode.statusPublished":
    "Salva come pubblicata ATTIVO — nuove pagine e salvataggi impostano la pagina come pubblicata e aggiornano subito mappa e indici.",
  "config.publishMode.savedDraft":
    "Flusso bozze ripristinato — le nuove pagine verranno salvate come bozze finché non promosse.",
  "config.publishMode.savedPublished":
    "Salva come pubblicata attivo — nuove pagine e salvataggi verranno pubblicati e indicizzati subito.",
};

export const CMS_LOCALE_DICTIONARIES = Object.freeze({
  en: Object.freeze(EN_MESSAGES),
  it: Object.freeze(IT_MESSAGES),
});

function getDefaultStorage(storage) {
  if (storage) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

/**
 * Normalizes a persisted CMS language preference to `"auto"`, `"en"`, or `"it"`.
 *
 * @param {unknown} raw
 * @returns {"auto"|"en"|"it"}
 */
export function normalizeCmsLanguagePref(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (CMS_LANGUAGE_PREFS.has(val)) return val;
  if (val.startsWith("it")) return "it";
  if (val.startsWith("en")) return "en";
  return "auto";
}

/**
 * Reads the persisted CMS interface language preference (`"auto"`, `"en"`, or `"it"`).
 *
 * @param {Pick<Storage, "getItem">|null} [storage=null]
 * @returns {"auto"|"en"|"it"}
 */
export function getCmsLanguagePref(storage = null) {
  try {
    if (storage) {
      const rawDirect = storage.getItem(CMS_LOCALE_STORAGE_KEY) ?? storage.getItem("cmsLocale");
      if (rawDirect !== null && rawDirect !== undefined && rawDirect !== "") {
        return normalizeCmsLanguagePref(rawDirect);
      }
      const store = createNSStore({ storage, namespace: "woosh" });
      const stored = store.getItem("cmsLocale");
      return normalizeCmsLanguagePref(stored);
    }
    const adapter = getDefaultStorage(null);
    if (!adapter) return "auto";
    const store = createNSStore({ storage: adapter, namespace: "woosh" });
    const stored = store.getItem("cmsLocale");
    if (stored !== null && stored !== undefined && stored !== "") {
      return normalizeCmsLanguagePref(stored);
    }
    const raw = adapter.getItem(CMS_LOCALE_STORAGE_KEY);
    return normalizeCmsLanguagePref(raw);
  } catch {
    return "auto";
  }
}

/**
 * Resolves the effective runtime locale (`"en"` or `"it"`) given preference & browser languages.
 *
 * @param {Object} [opts={}]
 * @param {"auto"|"en"|"it"} [opts.pref]
 * @param {readonly string[]|null} [opts.languages]
 * @param {string|null} [opts.language]
 * @returns {"en"|"it"}
 */
export function resolveCmsLocale({
  pref = null,
  languages = typeof navigator !== "undefined" ? navigator.languages : null,
  language = typeof navigator !== "undefined" ? navigator.language : null,
} = {}) {
  const normalizedPref = normalizeCmsLanguagePref(pref ?? getCmsLanguagePref());
  if (normalizedPref === "it") return "it";
  if (normalizedPref === "en") return "en";

  const candidateList = [];
  if (Array.isArray(languages)) {
    candidateList.push(...languages);
  }
  if (language) {
    candidateList.push(language);
  }

  for (const tag of candidateList) {
    if (String(tag || "").trim().toLowerCase().startsWith("it")) {
      return "it";
    }
  }
  return "en";
}

export const cmsI18n = new I18nEngine(resolveCmsLocale(), "en");
cmsI18n.addTranslations("en", EN_MESSAGES);
cmsI18n.addTranslations("it", IT_MESSAGES);

/**
 * Returns the current active CMS locale (`"en"` or `"it"`).
 *
 * @returns {"en"|"it"}
 */
export function getEffectiveCmsLocale() {
  return cmsI18n.locale === "it" ? "it" : "en";
}

/**
 * Synchronizes `cmsI18n` with persisted storage / browser language and returns the active locale.
 *
 * @param {Pick<Storage, "getItem">|null} [storage=null]
 * @returns {"en"|"it"}
 */
export function syncCmsLocaleFromStorage(storage = null) {
  const nextLocale = resolveCmsLocale({ pref: getCmsLanguagePref(storage) });
  if (cmsI18n.locale !== nextLocale) {
    cmsI18n.setLocale(nextLocale);
  }
  return nextLocale;
}

/**
 * Persists a CMS language preference (`"auto"` | `"en"` | `"it"`), updates `cmsI18n`,
 * and dispatches `woosh:cms-locale-change` on `document`.
 *
 * @param {"auto"|"en"|"it"} pref
 * @param {{ storage?: Pick<Storage, "setItem"|"getItem">|null }} [opts]
 * @returns {{ pref: "auto"|"en"|"it", locale: "en"|"it" }}
 */
export function setCmsLanguagePref(pref, { storage = null } = {}) {
  const normalizedPref = normalizeCmsLanguagePref(pref);
  try {
    if (storage) {
      storage.setItem(CMS_LOCALE_STORAGE_KEY, normalizedPref);
    } else {
      const adapter = getDefaultStorage(null);
      if (adapter) {
        const store = createNSStore({ storage: adapter, namespace: "woosh" });
        store.setItem("cmsLocale", normalizedPref);
      }
    }
  } catch {}

  const nextLocale = resolveCmsLocale({ pref: normalizedPref });
  cmsI18n.setLocale(nextLocale);

  if (typeof document !== "undefined" && typeof CustomEvent !== "undefined") {
    document.dispatchEvent(
      new CustomEvent(CMS_LOCALE_CHANGE_EVENT, {
        bubbles: true,
        composed: true,
        detail: { pref: normalizedPref, locale: nextLocale },
      })
    );
  }

  return { pref: normalizedPref, locale: nextLocale };
}

/**
 * Translates a CMS UI key using the isolated `cmsI18n` engine (never modifies `<html lang>`).
 *
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @param {Record<string, unknown>} [options]
 * @returns {string}
 */
export function cmt(key, params, options) {
  return cmsI18n.t(key, params, options);
}

/**
 * Subscribes to live CMS locale changes (`setCmsLanguagePref` or cross-tab storage updates).
 *
 * @param {(locale: "en"|"it") => void} callback
 * @returns {() => void}
 */
export function onCmsLocaleChange(callback) {
  if (typeof callback !== "function") return () => {};
  return cmsI18n.subscribe(callback);
}

/**
 * Applies `data-cms-i18n*` attribute translations inside a ShadowRoot or subtree
 * without touching host `<html lang>` or rebuilding interactive form inputs.
 *
 * Supported attributes:
 * - `data-cms-i18n`: sets `textContent`
 * - `data-cms-i18n-html`: sets `innerHTML` (for trusted static CMS translation fragments)
 * - `data-cms-i18n-placeholder`: sets `placeholder`
 * - `data-cms-i18n-title`: sets `title`
 * - `data-cms-i18n-aria-label`: sets `aria-label`
 *
 * @param {ParentNode|null} root
 */
export function applyCmsTranslationsToRoot(root) {
  if (!root || typeof root.querySelectorAll !== "function") return;

  const parseParams = (el) => {
    const raw = el.getAttribute?.("data-cms-i18n-params");
    if (!raw) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  };

  root.querySelectorAll("[data-cms-i18n]").forEach((el) => {
    const key = el.getAttribute("data-cms-i18n");
    if (key) el.textContent = cmt(key, parseParams(el));
  });

  root.querySelectorAll("[data-cms-i18n-html]").forEach((el) => {
    const key = el.getAttribute("data-cms-i18n-html");
    if (key) el.innerHTML = cmt(key, parseParams(el));
  });

  root.querySelectorAll("[data-cms-i18n-placeholder]").forEach((el) => {
    const key = el.getAttribute("data-cms-i18n-placeholder");
    if (key) el.setAttribute("placeholder", cmt(key, parseParams(el)));
  });

  root.querySelectorAll("[data-cms-i18n-title]").forEach((el) => {
    const key = el.getAttribute("data-cms-i18n-title");
    if (key) el.setAttribute("title", cmt(key, parseParams(el)));
  });

  root.querySelectorAll("[data-cms-i18n-aria-label]").forEach((el) => {
    const key = el.getAttribute("data-cms-i18n-aria-label");
    if (key) el.setAttribute("aria-label", cmt(key, parseParams(el)));
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === CMS_LOCALE_STORAGE_KEY || e.key === "woosh" || e.key === null) {
      syncCmsLocaleFromStorage();
    }
  });
}
