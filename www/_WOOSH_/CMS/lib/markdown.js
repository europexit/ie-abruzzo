/**
 * @file markdown.js
 * @module woosh/cms/lib/markdown
 * @description High-performance, zero-dependency CommonMark parser and bidirectional HTML converter.
 * @license AGPL-3.0-only
 */

import { escapeHtml } from "../../lib/utils.js";

/**
 * Parses inline Markdown constructs into HTML
 * (Code spans, images, links, bold, italic, strikethrough)
 */
export function parseInlineMarkdown(text) {
    if (!text) return '';

    // 1. Code spans first so markdown inside backticks is preserved verbatim
    const codeSpans = [];
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
        codeSpans.push(`<code>${escapeHtml(code)}</code>`);
        return `\x00CODE_${codeSpans.length - 1}_\x00`;
    });

    // 2. Images: ![alt](url)
    text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
        return `<img src="${escapeHtml(src.trim())}" alt="${escapeHtml(alt)}">`;
    });

    // 3. Links: [text](url)
    text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
        return `<a href="${escapeHtml(href.trim())}">${label}</a>`;
    });

    // 4. Bold + Italic: ***text*** or ___text___
    text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    text = text.replace(/___([^_]+)___/g, '<strong><em>$1</em></strong>');

    // 5. Bold: **text** or __text__
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');

    // 6. Italic: *text* or _text_
    text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    text = text.replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');

    // 7. Strikethrough: ~~text~~
    text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    // 8. Restore code spans
    text = text.replace(/\x00CODE_(\d+)_\x00/g, (_, idx) => codeSpans[parseInt(idx, 10)]);

    return text;
}

/**
 * Converts CommonMark Markdown string into clean semantic HTML
 * @param {string} md Markdown source text
 * @returns {string} Compiled HTML
 */
export function markdownToHtml(md) {
    if (!md || typeof md !== 'string') return '';

    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const result = [];

    let inCodeBlock = false;
    let codeBlockContent = [];
    let listStack = []; // Stack of { type: 'ul' | 'ol', indent: number }
    let inBlockquote = false;
    let blockquoteLines = [];
    let currentParagraph = [];

    function flushParagraph() {
        if (currentParagraph.length > 0) {
            const paraText = currentParagraph.join(' ');
            if (paraText.trim()) {
                result.push(`<p>${parseInlineMarkdown(paraText)}</p>`);
            }
            currentParagraph = [];
        }
    }

    function closeAllLists() {
        while (listStack.length > 0) {
            const top = listStack.pop();
            result.push(`</${top.type}>`);
        }
    }

    function closeBlockquote() {
        if (inBlockquote) {
            const inner = markdownToHtml(blockquoteLines.join('\n'));
            result.push(`<blockquote>\n${inner}\n</blockquote>`);
            inBlockquote = false;
            blockquoteLines = [];
        }
    }

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // --- Code Fences (```) ---
        const codeFence = line.match(/^```([a-zA-Z0-9_-]*)/);
        if (codeFence) {
            if (inCodeBlock) {
                result.push(`<pre><code>${escapeHtml(codeBlockContent.join('\n'))}</code></pre>`);
                inCodeBlock = false;
                codeBlockContent = [];
            } else {
                flushParagraph();
                closeAllLists();
                closeBlockquote();
                inCodeBlock = true;
                codeBlockContent = [];
            }
            continue;
        }

        if (inCodeBlock) {
            codeBlockContent.push(line);
            continue;
        }

        // --- Blockquotes (> ) ---
        const bqMatch = line.match(/^>\s?(.*)$/);
        if (bqMatch) {
            flushParagraph();
            closeAllLists();
            inBlockquote = true;
            blockquoteLines.push(bqMatch[1]);
            continue;
        } else if (inBlockquote) {
            closeBlockquote();
        }

        // --- Horizontal Rule (---, ***, ___) ---
        if (/^(?:---|\*\*\*|___)\s*$/.test(line)) {
            flushParagraph();
            closeAllLists();
            result.push('<hr>');
            continue;
        }

        // --- Headings (# to ######) ---
        const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
        if (headingMatch) {
            flushParagraph();
            closeAllLists();
            const level = headingMatch[1].length;
            const content = parseInlineMarkdown(headingMatch[2].trim());
            result.push(`<h${level}>${content}</h${level}>`);
            continue;
        }

        // --- Lists (Unordered & Ordered) ---
        const ulMatch = line.match(/^([ \t]*)(?:[\*\-\+])\s+(.*)$/);
        const olMatch = line.match(/^([ \t]*)(?:\d+)\.\s+(.*)$/);

        if (ulMatch || olMatch) {
            flushParagraph();
            const match = ulMatch || olMatch;
            const type = ulMatch ? 'ul' : 'ol';
            const indentLevel = match[1].length;
            const itemContent = parseInlineMarkdown(match[2].trim());

            // Check list nesting
            if (listStack.length === 0) {
                result.push(`<${type}>`);
                listStack.push({ type, indent: indentLevel });
            } else {
                const currentList = listStack[listStack.length - 1];
                if (indentLevel > currentList.indent) {
                    result.push(`<${type}>`);
                    listStack.push({ type, indent: indentLevel });
                } else if (indentLevel < currentList.indent) {
                    while (listStack.length > 0 && listStack[listStack.length - 1].indent > indentLevel) {
                        const closed = listStack.pop();
                        result.push(`</${closed.type}>`);
                    }
                    if (listStack.length === 0 || listStack[listStack.length - 1].type !== type) {
                        result.push(`<${type}>`);
                        listStack.push({ type, indent: indentLevel });
                    }
                } else if (currentList.type !== type) {
                    result.push(`</${currentList.type}>`);
                    listStack.pop();
                    result.push(`<${type}>`);
                    listStack.push({ type, indent: indentLevel });
                }
            }

            result.push(`<li>${itemContent}</li>`);
            continue;
        }

        // --- Blank Line ---
        if (!line.trim()) {
            flushParagraph();
            closeAllLists();
            continue;
        }

        // --- Paragraph Continuation or New Paragraph ---
        currentParagraph.push(line.trim());
    }

    flushParagraph();
    closeAllLists();
    closeBlockquote();

    if (inCodeBlock) {
        result.push(`<pre><code>${escapeHtml(codeBlockContent.join('\n'))}</code></pre>`);
    }

    return result.join('\n');
}

/**
 * Converts HTML element or string into clean CommonMark Markdown
 * @param {string} html HTML source string
 * @returns {string} Markdown equivalent
 */
export function htmlToMarkdown(html) {
    if (!html || typeof html !== 'string') return '';

    // If executed in Node / SSR without DOM, return cleaned raw text fallback
    if (typeof document === 'undefined') {
        return html;
    }

    const container = document.createElement('div');
    container.innerHTML = html;

    function walk(node) {
        if (!node) return '';

        // Text node
        if (node.nodeType === Node.TEXT_NODE) {
            return node.textContent;
        }

        // Not an element node
        if (node.nodeType !== Node.ELEMENT_NODE) {
            return '';
        }

        const tag = node.tagName.toLowerCase();
        const children = Array.from(node.childNodes).map(walk).join('');

        switch (tag) {
            case 'h1':
                return `\n# ${children.trim()}\n\n`;
            case 'h2':
                return `\n## ${children.trim()}\n\n`;
            case 'h3':
                return `\n### ${children.trim()}\n\n`;
            case 'h4':
                return `\n#### ${children.trim()}\n\n`;
            case 'h5':
                return `\n##### ${children.trim()}\n\n`;
            case 'h6':
                return `\n###### ${children.trim()}\n\n`;
            case 'p':
                return `\n${children.trim()}\n\n`;
            case 'strong':
            case 'b':
                return `**${children}**`;
            case 'em':
            case 'i':
                return `*${children}*`;
            case 'del':
            case 's':
            case 'strike':
                return `~~${children}~~`;
            case 'code':
                if (node.parentElement && node.parentElement.tagName.toLowerCase() === 'pre') {
                    return node.textContent;
                }
                return `\`${children}\``;
            case 'pre':
                return `\n\`\`\`\n${node.textContent.trim()}\n\`\`\`\n\n`;
            case 'blockquote': {
                const bqLines = children.trim().split('\n').map(l => `> ${l}`).join('\n');
                return `\n${bqLines}\n\n`;
            }
            case 'ul':
            case 'ol':
                return `\n${children}\n`;
            case 'li': {
                const isOrdered = node.parentElement && node.parentElement.tagName.toLowerCase() === 'ol';
                const prefix = isOrdered ? '1. ' : '- ';
                return `${prefix}${children.trim()}\n`;
            }
            case 'a': {
                const href = node.getAttribute('href') || '';
                return `[${children.trim()}](${href})`;
            }
            case 'img': {
                const src = node.getAttribute('src') || '';
                const alt = node.getAttribute('alt') || '';
                return `![${alt}](${src})`;
            }
            case 'hr':
                return '\n---\n\n';
            case 'br':
                return '\n';
            default:
                return children;
        }
    }

    const md = walk(container);
    return md
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
