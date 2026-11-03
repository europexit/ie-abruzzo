/**
 * A web component that displays peer pages or sub-pages based on the current context.
 * 
 * Logic:
 * - If current page is NOT index.html: Displays all pages in the same folder (excluding index.html).
 * - If current page IS index.html: Displays all index.html pages that share the same rel="up" link.
 * 
 * @license AGPL-3.0-only
 * @customElement peer-page-indexer
 */
export class PeerPageIndexer extends HTMLElement {
    constructor() {
        super();
        this._sitemapUrls = [];
    }

    async connectedCallback() {
        this.innerHTML = `<span class="indexer-loading" aria-live="polite" style="color: var(--primary-color, #0056b3); font-style: italic;">🔍 Recupero pagine correlate...</span>`;
        
        try {
            await this._loadSitemap();
            const peers = await this._getPeers();
            await this._render(peers);
        } catch (error) {
            console.error("[peer-page-indexer] Error:", error);
            this.innerHTML = `<!-- peer-page-indexer failed: ${error.message} -->`;
        }
    }

    async _loadSitemap() {
        const sitemapPath = "/_WOOSH_/sitemap.html";
        const response = await fetch(sitemapPath);
        if (!response.ok) throw new Error(`Could not fetch sitemap at ${sitemapPath}`);

        const htmlText = await response.text();
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlText, "text/html");
        const links = doc.querySelectorAll("#sitemap-nav a, .sitemap-list a, nav a");

        const origin = window.location.origin;
        this._sitemapUrls = Array.from(links).map((a) => {
            let url = a.getAttribute("href") || "";
            if (url.startsWith(origin)) {
                url = url.substring(origin.length);
            }
            return url;
        }).filter(Boolean);
    }

    async _getPeers() {
        const currentPath = window.location.pathname;
        const isIndex = currentPath.endsWith('index.html') || currentPath.endsWith('/');
        
        if (!isIndex) {
            // Case A: Not index.html -> Show pages in same folder
            const folder = currentPath.substring(0, currentPath.lastIndexOf('/') + 1);
            return this._sitemapUrls.filter(path => {
                // Ensure it's in the same folder
                if (!path.startsWith(folder)) return false;
                // Exclude current page
                if (path === currentPath) return false;
                // Exclude index.html
                if (path.endsWith('index.html')) return false;
                
                // Ensure it's not in a subfolder
                const relativePath = path.substring(folder.length);
                return relativePath.indexOf('/') === -1;
            });
        } else {
            // Case B: Is index.html -> Show peer index.html pages with same rel="up"
            const currentRelUp = document.head.querySelector('link[rel="up"]')?.getAttribute('href');
            if (!currentRelUp) return [];

            const absoluteCurrentRelUp = new URL(currentRelUp, window.location.href).href;
            
            // Filter all index.html pages except current one
            const indexPages = this._sitemapUrls.filter(path => {
                const isMatch = path.endsWith('index.html');
                const isCurrent = path === currentPath || (path === '/' && currentPath === '/index.html') || (path === '/index.html' && currentPath === '/');
                return isMatch && !isCurrent;
            });
            
            const peerIndices = [];
            for (const path of indexPages) {
                try {
                    const res = await fetch(path);
                    if (!res.ok) continue;
                    const html = await res.text();
                    const doc = new DOMParser().parseFromString(html, "text/html");
                    const relUp = doc.head.querySelector('link[rel="up"]')?.getAttribute('href');
                    if (relUp) {
                        const absoluteRelUp = new URL(relUp, new URL(path, window.location.origin).href).href;
                        if (absoluteRelUp === absoluteCurrentRelUp) {
                            peerIndices.push(path);
                        }
                    }
                } catch (e) {
                    console.warn(`[peer-page-indexer] Failed to check peer status for ${path}`, e);
                }
            }
            return peerIndices;
        }
    }

    async _render(paths) {
        if (paths.length === 0) {
            this.innerHTML = '<!-- peer-page-indexer: No peers found -->';
            return;
        }

        const container = document.createElement('div');
        container.className = 'peer-indexer-container';
        
        const ul = document.createElement('ul');
        ul.className = 'woosh-peer-indexer-list';
        ul.style.cssText = `
            list-style: none;
            padding: 0;
            margin: 1rem 0;
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
            gap: 1rem;
        `;

        for (const path of paths) {
            const li = document.createElement('li');
            li.style.cssText = `
                background: var(--block-bg, #f9f9f9);
                border-radius: 8px;
                transition: transform 0.2s, box-shadow 0.2s;
                border: 1px solid rgba(0,0,0,0.05);
            `;
            
            const a = document.createElement('a');
            a.href = path;
            a.style.cssText = `
                display: block;
                padding: 1rem;
                text-decoration: none;
                color: var(--text-color, #333);
                font-weight: 500;
            `;
            
            // Hover effect
            li.onmouseenter = () => {
                li.style.transform = 'translateY(-2px)';
                li.style.boxShadow = '0 4px 12px rgba(0,0,0,0.1)';
            };
            li.onmouseleave = () => {
                li.style.transform = 'translateY(0)';
                li.style.boxShadow = 'none';
            };
            
            // Fetch title if possible
            try {
                const res = await fetch(path);
                const html = await res.text();
                const doc = new DOMParser().parseFromString(html, "text/html");
                let title = doc.querySelector('title')?.innerText;
                
                // Fallback cleanups
                if (title) {
                    title = title.split('|')[0].split('-')[0].trim();
                } else {
                    title = path.split('/').pop().replace('.html', '').replace(/[-_]/g, ' ');
                }
                a.textContent = title;
            } catch (e) {
                a.textContent = path.split('/').pop();
            }
            
            li.appendChild(a);
            ul.appendChild(li);
        }

        this.innerHTML = '';
        this.appendChild(ul);
    }
}

if (typeof customElements !== "undefined" && !customElements.get("peer-page-indexer")) {
    customElements.define("peer-page-indexer", PeerPageIndexer);
}
