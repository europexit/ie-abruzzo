/**
 * A web component that dynamically generates an <h1> containing the page title.
 * 
 * Strategy:
 * 1. Use document.title if it exists and is not empty.
 * 2. Fallback to "Untitled Page" if no title is found.
 * 
 * @license AGPL-3.0-only
 * @customElement woosh-page-title
 * 
 * @example
 * <woosh-page-title></woosh-page-title>
 */
export class PageTitle extends HTMLElement {
    constructor() {
        super();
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
        // Observe changes to <title> in <head>
        this._observer = new MutationObserver((mutations) => {
            let shouldUpdate = false;
            for (const mutation of mutations) {
                const target = mutation.target;

                // 1. Check for title tag text changes (characterData on the text node)
                if (mutation.type === 'characterData') {
                    if (target.parentElement?.nodeName === 'TITLE') {
                        shouldUpdate = true;
                        break;
                    }
                }

                // 2. Watch for the title tag being added to head
                if (mutation.type === 'childList') {
                    for (const node of mutation.addedNodes) {
                        if (node.nodeName === 'TITLE') {
                            shouldUpdate = true;
                            break;
                        }
                    }
                    if (shouldUpdate) break;
                }
                
                // 3. Fallback for title element directly
                if (target.nodeName === 'TITLE') {
                    shouldUpdate = true;
                    break;
                }
            }

            if (shouldUpdate) {
                this.render();
            }
        });

        // Observe head for title tag presence and content
        this._observer.observe(document.head, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }

    render() {
        let title = document.title?.trim();

        // Final fallback
        if (!title) {
            title = "Untitled Page";
        }

        // Create the H1 if it doesn't exist, or update it
        let h1 = this.querySelector('h1');
        if (!h1) {
            h1 = document.createElement('h1');
            h1.classList.add('auto-title');
            this.innerHTML = '';
            this.appendChild(h1);
        }
        
        if (h1.textContent !== title) {
            h1.textContent = title;
        }
    }
}

if (typeof customElements !== "undefined" && !customElements.get("auto-page-title")) {
    customElements.define("auto-page-title", PageTitle);
}
