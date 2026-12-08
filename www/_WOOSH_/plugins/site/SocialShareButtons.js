/**
 * @file SocialShareButtons.js
 * @module woosh/plugins/site/SocialShareButtons
 * @description Vanilla Site Web Component (`<social-share-buttons>`) providing accessible
 * social media share actions for the current page URL and title.
 *
 * @customElement social-share-buttons
 * @license AGPL-3.0-only
 * 
 * @example <caption>Basic HTML Usage</caption>
 * <social-share-buttons></social-share-buttons>
 *
 * @example <caption>JavaScript Module Registration</caption>
 * import { SocialShareButtons } from './path/to/SocialShareButtons.js';
 * customElements.define('social-share-buttons', SocialShareButtons);
 *
 * @example <caption>Custom Styling with CSS Variables</caption>
 * <style>
 *   social-share-buttons {
 *     --button-bg: #f0f0f0;
 *     --button-hover: #e0e0e0;
 *     --button-text: #333;
 *     --button-padding: 8px 12px;
 *     --button-gap: 8px;
 *   }
 * </style>
 *
 * @property {string} [data-include] - Comma-separated list of platforms to include (e.g., "facebook,twitter,linkedin")
 * @property {string} [data-theme=light] - Color theme ('light' or 'dark')
 * 
 * @fires SocialShareButtons#share - When a share button is clicked
 * @fires SocialShareButtons#loaded - When the component has finished loading
 * 
 * @cssproperty [--button-bg=#eee] - Background color of the share buttons
 * @cssproperty [--button-hover=#ddd] - Background color on button hover
 * @cssproperty [--button-text=#222] - Text color of the buttons
 * @cssproperty [--button-padding=8px 12px] - Padding of the buttons
 * @cssproperty [--button-gap=12px] - Gap between buttons
 * @cssproperty [--button-border-radius=4px] - Border radius of the buttons
 */

import { registerWooshPlugin } from "../../lib/engine.js";

/**
 * Accessible social sharing bar Web Component.
 * @extends HTMLElement
 */
export class SocialShareButtons extends HTMLElement {
  /**
   * Creates an instance of SocialShareButtons.
   * Initializes the component with default social share buttons.
   */
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._observer = null;
  }

  connectedCallback() {
    this.render();
    this._setupObserver();
  }

  disconnectedCallback() {
    if (this._observer) {
      this._observer.disconnect();
    }
  }

  _setupObserver() {
    this._observer = new MutationObserver(() => {
      this.render();
    });

    const titleTag = document.head.querySelector('title');
    if (titleTag) {
      this._observer.observe(titleTag, {
        characterData: true,
        childList: true,
        subtree: true
      });
    }
  }

  render() {
    const pageUrl = encodeURIComponent(window.location.href);
    const pageTitle = encodeURIComponent(document.title);

    // SVG icons for popular and alternative social sites
    const svgIcons = {
      facebook: `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="#1877F2" xmlns="http://www.w3.org/2000/svg">
          <path d="M22.675 0H1.325C0.593 0 0 0.593 0 1.325V22.675C0 23.407 0.593 24 1.325 24H12.82V14.708H9.692V11.077H12.82V8.414C12.82 5.348 14.657 3.68 17.404 3.68C18.703 3.68 19.853 3.774 20.152 3.814V7.02L18.035 7.021C16.415 7.021 16.12 7.81 16.12 8.912V11.075H20.039L19.57 14.706H16.12V24H22.675C23.407 24 24 23.407 24 22.675V1.325C24 0.593 23.407 0 22.675 0Z"/>
        </svg> `,
      twitter: `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="#1DA1F2" xmlns="http://www.w3.org/2000/svg">
          <path d="M23.954 4.569c-0.885 0.392-1.83 0.656-2.825 0.775 1.014-0.608 1.794-1.574 2.163-2.724-0.951 0.564-2.005 0.974-3.127 1.195-0.897-0.957-2.178-1.555-3.594-1.555-2.723 0-4.928 2.206-4.928 4.928 0 0.39 0.045 0.765 0.127 1.124-4.094-0.205-7.725-2.165-10.158-5.144-0.424 0.729-0.666 1.577-0.666 2.476 0 1.708 0.87 3.216 2.188 4.099-0.807-0.026-1.566-0.247-2.229-0.616v0.061c0 2.386 1.698 4.374 3.95 4.827-0.413 0.111-0.849 0.171-1.296 0.171-0.317 0-0.626-0.03-0.928-0.086 0.627 1.956 2.444 3.379 4.6 3.419-1.68 1.318-3.808 2.105-6.115 2.105-0.397 0-0.79-0.023-1.175-0.069 2.179 1.397 4.768 2.213 7.557 2.213 9.054 0 14.002-7.496 14.002-13.986 0-0.21-0.005-0.423-0.014-0.633 0.962-0.695 1.797-1.562 2.457-2.549z"/>
        </svg> `,
      linkedin: `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="#0A66C2" xmlns="http://www.w3.org/2000/svg">
          <path d="M20.447 20.452H16.89V14.845C16.89 13.437 16.864 11.628 14.906 11.628C12.92 11.628 12.635 13.16 12.635 14.74V20.451H9.08V9H12.5V10.56H12.55C13.03 9.634 14.225 8.658 16.005 8.658C19.57 8.658 20.447 11.023 20.447 14.095V20.452ZM5.337 7.433C4.18 7.433 3.25 6.5 3.25 5.34C3.25 4.18 4.18 3.25 5.337 3.25C6.495 3.25 7.425 4.18 7.425 5.34C7.425 6.5 6.495 7.433 5.337 7.433ZM7.119 20.452H3.555V9H7.119V20.452ZM22.225 0H1.771C0.792 0 0 0.774 0 1.729V22.271C0 23.226 0.792 24 1.771 24H22.225C23.2 24 24 23.226 24 22.271V1.729C24 0.774 23.2 0 22.225 0Z"/>
        </svg> `,
      telegram: `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 240 240" fill="#0088cc" xmlns="http://www.w3.org/2000/svg">
          <circle cx="120" cy="120" r="120" fill="#0088cc"/>
          <path d="M95 165l-7-45 98-45-98 45-7 45z" fill="#fff"/>
        </svg> `,
      mastodon: `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="#3088d4" xmlns="http://www.w3.org/2000/svg">
          <path d="M12 0C5.373 0 0 5.373 0 12c0 6.627 5.373 12 12 12c6.627 0 12-5.373 12-12c0-6.627-5.373-12-12-12zm4.5 17.5c-1.5 0-2.25-1.125-2.25-1.125S13.5 17 12 17c-2.25 0-3-2.25-3-3.375V8.25h1.5v5.25c0 .75.75 1.5 1.5 1.5c1.5 0 2.25-1.125 2.25-1.125V8.25h1.5v6.75c0 1.125-.75 2.25-2.25 2.25z"/>
        </svg> `,
    };

    // Share URLs for each platform
    const shareUrls = {
      facebook: `https://www.facebook.com/sharer/sharer.php?u=${pageUrl}`,
      twitter: `https://twitter.com/intent/tweet?url=${pageUrl}&text=${pageTitle}`,
      linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${pageUrl}`,
      telegram: `https://t.me/share/url?url=${pageUrl}&text=${pageTitle}`,
      mastodon: `https://mastodon.social/share?text=${pageTitle}%20${pageUrl}`,
    };

    const container = document.createElement("div");

    const createButton = (name, svg, shareUrl) => {
      const btn = document.createElement("button");
      btn.setAttribute("aria-label", `Share on ${name}`);
      btn.innerHTML = svg + `<span>${name}</span>`;
      btn.addEventListener("click", () => {
        window.open(
          shareUrl,
          "_blank",
          "noopener,noreferrer,width=600,height=400",
        );
      });
      return btn;
    };

    container.appendChild(createButton("Facebook", svgIcons.facebook, shareUrls.facebook));
    container.appendChild(createButton("Twitter", svgIcons.twitter, shareUrls.twitter));
    container.appendChild(createButton("LinkedIn", svgIcons.linkedin, shareUrls.linkedin));
    container.appendChild(createButton("Telegram", svgIcons.telegram, shareUrls.telegram));
    container.appendChild(createButton("Mastodon", svgIcons.mastodon, shareUrls.mastodon));

    // Styles
    const styleId = "social-share-styles";
    let style = this.shadowRoot.getElementById(styleId);
    if (!style) {
      style = document.createElement("style");
      style.id = styleId;
      style.textContent = `
        :host {
          display: flex;
          gap: 12px;
          justify-content: center;
          align-items: center;
          flex-wrap: wrap;
          font-family: var(--font-ui, var(--font-sans, inherit));
        }
        button {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 8px 12px;
          border: none;
          border-radius: 4px;
          cursor: pointer;
          background-color: var(--button-bg, #eee);
          transition: background-color 0.3s ease;
          font-size: 14px;
          color: var(--button-text, inherit);
          font-family: inherit;
        }
        button:hover {
          background-color: var(--button-hover, #ddd);
        }
        svg {
          width: 20px;
          height: 20px;
          flex-shrink: 0;
        }
      `;
    }

    this.shadowRoot.innerHTML = '';
    this.shadowRoot.append(style, container);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("social-share-buttons")) {
  customElements.define("social-share-buttons", SocialShareButtons);
}

registerWooshPlugin({
  id: "site-social-share-buttons",
  category: "site",
  tagName: "social-share-buttons",
  description: "Accessible social share button strip.",
});
