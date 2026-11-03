/**
 * A web component that generates a dynamic index (list of links).
 * It starts from the specified 'start' URL, fetches the page, 
 * extracts the title, and adds it as a list item.
 * If the fetched page contains a <link rel="next" href="...">,
 * it recursively follows the link and adds subsequent pages.
 * 
 * @license AGPL-3.0-only
 * @customElement dynamic-indexer
 * 
 * @property {string} start - The URI of the first HTML file to include. Required.
 * @property {boolean} [reverse] - Optional attribute to render the items in reverse order.
 * 
 * @example
 * <!-- Basic usage -->
 * <dynamic-indexer start="post-1.html"></dynamic-indexer>
 * 
 * @example
 * <!-- Render index in reverse order -->
 * <dynamic-indexer start="post-1.html" reverse></dynamic-indexer>
 */
export class Indexer extends HTMLElement {
    constructor() {
        super();
        this._maxDepth = 100;
        this._visited = new Set();
    }

    async connectedCallback() {
        const start = this.getAttribute("start");
        if (!start) {
            this.innerHTML = "<!-- dynamic-indexer: No start attribute specified -->";
            return;
        }

        // Render loading state
        this.innerHTML = `<span class="indexer-loading" aria-live="polite">&#x23F3; Loading index...</span>`;

        const ul = document.createElement('ul');
        ul.classList.add('woosh-dynamic-indexer-list');

        let currentUrl = start;
        let depth = 0;

        try {
            while (currentUrl && depth < this._maxDepth) {
                // Ensure URLs are absolute for deduplication and fetching
                const absoluteUrl = new URL(currentUrl, window.location.href).href;

                if (this._visited.has(absoluteUrl)) {
                    console.warn(`[dynamic-indexer] Loop detected. Already visited: ${absoluteUrl}`);
                    break;
                }
                this._visited.add(absoluteUrl);

                const response = await fetch(absoluteUrl);
                if (!response.ok) {
                    console.warn(`[dynamic-indexer] Failed to fetch ${absoluteUrl}: ${response.status}`);
                    break;
                }

                const html = await response.text();
                const parser = new DOMParser();
                const doc = parser.parseFromString(html, "text/html");

                // Extract Title
                let title = doc.querySelector('title')?.innerText?.trim();
                const ogTitle = doc.querySelector('meta[property="og:title"]');
                if (!title && ogTitle && ogTitle.content) {
                    title = ogTitle.content.trim();
                }
                if (!title) {
                    title = currentUrl.split('/').pop() || currentUrl; // Fallback to filename/URL
                }

                // Create list item
                const li = document.createElement('li');
                const a = document.createElement('a');

                // If it's a relative URL originally, we might want to construct a link relative to current window
                // But for simplicity, we just use absoluteUrl as we know it's correctly resolved
                // Using URL object to extract path + search + hash to make it somewhat relative
                // Actually, just assigning it is fine.
                a.href = currentUrl;
                a.textContent = title;
                li.appendChild(a);

                if (this.hasAttribute('reverse') && this.getAttribute('reverse') !== 'false') {
                    ul.prepend(li);
                } else {
                    ul.appendChild(li);
                }

                // Follow rel="next"
                const nextLink = doc.querySelector('link[rel="next"]');
                if (nextLink) {
                    const nextHref = nextLink.getAttribute('href');
                    if (nextHref) {
                        // resolve next page URL from the context of absoluteUrl
                        const resolvedNext = new URL(nextHref, absoluteUrl).href;
                        // Use it for next iteration
                        currentUrl = resolvedNext;
                    } else {
                        currentUrl = null;
                    }
                } else {
                    currentUrl = null;
                }

                depth++;
            }

            // Replace loading state with the generated list
            this.innerHTML = '';
            // Only append UL if we actually found items
            if (ul.children.length > 0) {
                this.appendChild(ul);
            } else {
                this.innerHTML = `<!-- dynamic-indexer: No items found starting from ${start} -->`;
            }

        } catch (error) {
            console.error(`[dynamic-indexer] Error:`, error);
            this.innerHTML = `<!-- dynamic-indexer failed to load: ${error.message} -->`;
        }
    }
}

if (typeof customElements !== "undefined" && !customElements.get("dynamic-indexer")) {
    customElements.define("dynamic-indexer", Indexer);
}
