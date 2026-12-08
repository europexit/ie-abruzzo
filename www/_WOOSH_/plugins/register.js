/**
 * @file register.js
 * @module woosh/plugins/register
 * @description Master built-site Web Component registry for WOOSH CMS.
 * Imports only production-safe plugin tiers:
 * 1. **Vanilla Site Plugins** (`./site/*`): pure UI elements with zero CMS coupling.
 * 2. **WOOSH Hybrid Plugins** (`./woosh/*`): site features with optional CMS DOM-event hooks.
 *
 * Notice: CMS-specific components (`/_WOOSH_/CMS/`) are NEVER imported here so deleting
 * `/_WOOSH_/CMS` on a production site leaves zero broken imports or console errors.
 *
 * @license AGPL-3.0-only
 */

// ── Tier 1: Vanilla Site Web Components ─────────────────────────────────────
import "./site/ThemeSwitcher.js";
import "./site/SiteMenu.js";
import "./site/Breadcrumbs.js";
import "./site/JsonLdBreadcrumbs.js";
import "./site/PageTitle.js";
import "./site/SvgIcon.js";
import "./site/SlideShow.js";
import "./site/SocialShareButtons.js";
import "./site/PayPalButton.js";
import "./site/StripeButton.js";
import "./site/CopyableField.js";
import "./site/FlashMsg.js";
import "./site/DoubleTap.js";
import "./site/SeoAuditor.js";
import "./site/I18nProvider.js";

// ── Tier 2: WOOSH Hybrid & Adapter Web Components ───────────────────────────
import "./woosh/IncludeHtml.js";
import "./woosh/Indexer.js";
import "./woosh/PeerPageIndexer.js";
import "./woosh/MetaFallbacks.js";
import "./woosh/PageMeshSearch.js";
import "./woosh/SeoAuditorAdapter.js";
