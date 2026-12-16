/**
 * @file blockEditorCore.js
 * @module woosh/cms/lib/blockEditorCore
 * @description Pure indentation, keyboard editing, and HTML/Markdown tag-parsing helpers for BlockEditor.
 * @license AGPL-3.0-only
 */

import { escapeHtml } from '../../lib/utils.js';

const RAW_WHITESPACE_TAGS = ['pre', 'textarea', 'script', 'style'];

function unescapeHtmlEntities(str) {
    if (!str || typeof str !== 'string') return '';
    return str
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&#x27;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&');
}

function longestCommonWhitespacePrefix(a, b) {
    const len = Math.min(a.length, b.length);
    let i = 0;
    while (i < len && a[i] === b[i]) {
        i++;
    }
    return a.slice(0, i);
}

/**
 * Tracks opening/closing of raw-whitespace HTML tags (<pre>, <textarea>, <script>, <style>)
 * across lines so indentation stripping/re-application never corrupts verbatim code blocks.
 * @param {string} line
 * @param {string|null} currentRawTag
 * @returns {string|null}
 */
function advanceRawTagState(line, currentRawTag) {
    const tagRegex = /<\/?([a-zA-Z0-9-]+)(?:\s[^>]*)?>/g;
    let state = currentRawTag;
    let match;
    while ((match = tagRegex.exec(line)) !== null) {
        const full = match[0];
        const tag = match[1].toLowerCase();
        if (!RAW_WHITESPACE_TAGS.includes(tag)) continue;
        const isClosing = full.startsWith('</');
        if (!isClosing && !state) {
            state = tag;
        } else if (isClosing && state === tag) {
            state = null;
        }
    }
    return state;
}

/**
 * Detects the dominant indentation unit used in a block of HTML/text.
 * @param {string} text
 * @param {string} [fallback='    ']
 * @returns {string}
 */
export function detectIndentUnit(text, fallback = '    ') {
    if (!text || typeof text !== 'string') return fallback;
    const lines = text.split(/\r?\n/);
    let hasTab = false;
    const spaceCounts = [];

    for (const line of lines) {
        if (!line.trim()) continue;
        const m = line.match(/^([ \t]+)/);
        if (!m) continue;
        const ws = m[1];
        if (ws.startsWith('\t')) {
            hasTab = true;
            break;
        }
        if (/^ +$/.test(ws)) {
            spaceCounts.push(ws.length);
        }
    }

    if (hasTab) return '\t';
    if (spaceCounts.length === 0) return fallback;

    const minSpaces = Math.min(...spaceCounts);
    if (minSpaces === 2) return '  ';
    if (minSpaces === 4) return '    ';
    if (minSpaces > 2) {
        const hasTwoStep = spaceCounts.some((n) => n % 4 === 2);
        if (hasTwoStep) return '  ';
        return '    ';
    }
    return fallback;
}

/**
 * Strips shared leading block indentation from element innerHTML while preserving
 * relative nested indentation and protecting raw-whitespace blocks (<pre>, <textarea>, etc.).
 * Also handles blocks where line 0 begins inline before indented subsequent lines.
 *
 * @param {string} rawHtml
 * @returns {{ text: string, indentState: object|null }}
 */
export function stripBlockIndentation(rawHtml) {
    if (!rawHtml || typeof rawHtml !== 'string') {
        return { text: rawHtml || '', indentState: null };
    }

    let prefixNewline = false;
    let newlineChar = '\n';
    let suffixNewline = false;
    let suffixIndent = '';

    let content = rawHtml;
    if (content.startsWith('\r\n')) {
        prefixNewline = true;
        newlineChar = '\r\n';
        content = content.slice(2);
    } else if (content.startsWith('\n')) {
        prefixNewline = true;
        newlineChar = '\n';
        content = content.slice(1);
    }

    const trailingMatch = content.match(/(\r?\n)([ \t]*)$/);
    if (trailingMatch) {
        suffixNewline = true;
        if (!prefixNewline && trailingMatch[1] === '\r\n') {
            newlineChar = '\r\n';
        }
        suffixIndent = trailingMatch[2];
        content = content.slice(0, trailingMatch.index);
    }

    const lines = content.split(/\r?\n/);
    if (lines.length <= 1 && !prefixNewline && !suffixNewline) {
        return { text: rawHtml, indentState: null };
    }

    const lineMeta = [];
    let rawTagState = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const insideRawBeforeLine = rawTagState !== null;
        lineMeta.push({
            index: i,
            line,
            isBlank: line.trim().length === 0,
            insideRaw: insideRawBeforeLine,
        });
        rawTagState = advanceRawTagState(line, rawTagState);
    }

    const candidateLines = lineMeta.filter((m) => !m.isBlank && !m.insideRaw);
    if (candidateLines.length === 0) {
        return { text: rawHtml, indentState: null };
    }

    let firstLineInline = false;
    let scopedCandidates = candidateLines;
    const firstCandidate = candidateLines[0];
    const firstLeading = (firstCandidate.line.match(/^[ \t]*/) || [''])[0];

    if (!prefixNewline && firstCandidate.index === 0 && firstLeading.length === 0) {
        // Line 0 starts immediately (e.g. "<p>First\n    Second</p>" or "First\n    Second")
        const tailCandidates = candidateLines.slice(1);
        if (tailCandidates.length === 0) {
            return { text: rawHtml, indentState: null };
        }
        firstLineInline = true;
        scopedCandidates = tailCandidates;
    }

    let commonIndent = null;
    for (const item of scopedCandidates) {
        const ws = (item.line.match(/^[ \t]*/) || [''])[0];
        if (!ws) {
            commonIndent = '';
            break;
        }
        commonIndent = commonIndent === null
            ? ws
            : longestCommonWhitespacePrefix(commonIndent, ws);
        if (!commonIndent) break;
    }

    if (!commonIndent) {
        if (prefixNewline || suffixNewline) {
            // Still track wrapper newline layout even when lines start at column 0
            return {
                text: lines.join('\n'),
                indentState: {
                    indent: '',
                    firstLineInline: false,
                    indentUnit: detectIndentUnit(content),
                    prefixNewline,
                    newlineChar,
                    suffixNewline,
                    suffixIndent,
                },
            };
        }
        return { text: rawHtml, indentState: null };
    }

    const strippedLines = lineMeta.map((item) => {
        if (item.isBlank) return '';
        if (item.insideRaw) return item.line;
        if (firstLineInline && item.index === 0) return item.line;
        if (item.line.startsWith(commonIndent)) {
            return item.line.slice(commonIndent.length);
        }
        return item.line;
    });

    const strippedText = strippedLines.join('\n');
    const indentUnit = detectIndentUnit(strippedText, detectIndentUnit(commonIndent));

    return {
        text: strippedText,
        indentState: {
            indent: commonIndent,
            firstLineInline,
            indentUnit,
            prefixNewline,
            newlineChar,
            suffixNewline,
            suffixIndent,
        },
    };
}

/**
 * Re-applies stripped indentation (or contextual parent indentation for newly multiline blocks)
 * while keeping lines inside <pre>, <textarea>, <script>, and <style> blocks completely verbatim.
 *
 * @param {string} text
 * @param {object|null} indentState
 * @param {{ baseIndent?: string, indentUnit?: string, isRawElement?: boolean }|null} [contextIndent=null]
 * @returns {string}
 */
export function applyBlockIndentation(text, indentState, contextIndent = null) {
    if (!text || !text.trim()) {
        return '';
    }

    if (contextIndent?.isRawElement) {
        return text;
    }

    const normalized = text.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');

    let effectiveState = indentState;
    if (!effectiveState && lines.length > 1 && contextIndent && (contextIndent.baseIndent || contextIndent.indentUnit)) {
        const base = contextIndent.baseIndent || '';
        const unit = contextIndent.indentUnit || '    ';
        effectiveState = {
            indent: base + unit,
            firstLineInline: false,
            indentUnit: unit,
            prefixNewline: true,
            newlineChar: '\n',
            suffixNewline: true,
            suffixIndent: base,
        };
    }

    if (!effectiveState) {
        if (lines.length === 1) {
            return normalized.trim();
        }
        // Trim only leading/trailing blank lines so intentional relative indentation on multiline input survives
        let start = 0;
        let end = lines.length - 1;
        while (start <= end && !lines[start].trim()) start++;
        while (end >= start && !lines[end].trim()) end--;
        return lines.slice(start, end + 1).join('\n');
    }

    const {
        indent = '',
        firstLineInline = false,
        prefixNewline = false,
        newlineChar = '\n',
        suffixNewline = false,
        suffixIndent = '',
    } = effectiveState;

    const indentedLines = [];
    let rawTagState = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const insideRawBeforeLine = rawTagState !== null;
        rawTagState = advanceRawTagState(line, rawTagState);

        if (insideRawBeforeLine) {
            indentedLines.push(line);
            continue;
        }
        if (line.trim().length === 0) {
            indentedLines.push('');
            continue;
        }
        if (firstLineInline && i === 0) {
            indentedLines.push(line);
            continue;
        }
        indentedLines.push(indent + line);
    }

    let result = indentedLines.join(newlineChar);
    if (prefixNewline) {
        result = newlineChar + result;
    }
    if (suffixNewline) {
        result = result + newlineChar + (suffixIndent || '');
    }
    return result;
}

/**
 * Infers surrounding indentation context for a block element inside a parent/host container.
 * Used when creating new blocks or expanding a single-line block into multiline HTML.
 *
 * @param {Element|null} targetEl
 * @param {Element|null} editRoot
 * @param {Element|null} hostEl
 * @returns {{ baseIndent: string, indentUnit: string, isRawElement: boolean }}
 */
export function inferParentIndentContext(targetEl, editRoot, hostEl) {
    const isRawElement = Boolean(
        targetEl &&
        targetEl.tagName &&
        RAW_WHITESPACE_TAGS.includes(targetEl.tagName.toLowerCase())
    );
    if (isRawElement) {
        return { baseIndent: '', indentUnit: '    ', isRawElement: true };
    }

    let baseIndent = '';
    const refParent = targetEl && targetEl !== hostEl
        ? (targetEl.parentElement || editRoot || hostEl)
        : (editRoot || hostEl);

    if (targetEl && targetEl !== hostEl) {
        const prev = targetEl.previousSibling;
        if (prev && prev.nodeType === 3) {
            const match = prev.textContent.match(/(?:^|\n)([ \t]+)$/);
            if (match) baseIndent = match[1];
        }
    } else if (refParent) {
        // Infer child indentation from existing sibling elements inside editRoot
        const children = Array.from(refParent.children || []);
        for (const child of children) {
            const prev = child.previousSibling;
            if (prev && prev.nodeType === 3) {
                const match = prev.textContent.match(/(?:^|\n)([ \t]+)$/);
                if (match) {
                    baseIndent = match[1];
                    break;
                }
            }
        }
    }

    const sampleHtml = refParent?.innerHTML || hostEl?.innerHTML || '';
    const indentUnit = detectIndentUnit(baseIndent || sampleHtml, '    ');

    return {
        baseIndent,
        indentUnit,
        isRawElement: false,
    };
}

/**
 * Handles Tab / Shift+Tab indentation on a textarea value & selection range.
 * @param {string} value
 * @param {number} selectionStart
 * @param {number} selectionEnd
 * @param {string} [indentUnit='    ']
 * @param {boolean} [shiftKey=false]
 * @returns {{ value: string, selectionStart: number, selectionEnd: number }}
 */
export function applyTabIndent(value, selectionStart, selectionEnd, indentUnit = '    ', shiftKey = false) {
    const text = typeof value === 'string' ? value : '';
    const start = Math.max(0, Math.min(selectionStart ?? 0, text.length));
    const end = Math.max(start, Math.min(selectionEnd ?? start, text.length));
    const unit = indentUnit || '    ';

    const selected = text.slice(start, end);
    const firstLineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const isFullLineSelection =
        start !== end &&
        start === firstLineStart &&
        (end === text.length || text[end] === '\n' || text[end - 1] === '\n');
    const isMultiLine = selected.includes('\n');

    if (!shiftKey && !isMultiLine && !isFullLineSelection) {
        const nextVal = text.slice(0, start) + unit + text.slice(end);
        const caret = start + unit.length;
        return { value: nextVal, selectionStart: caret, selectionEnd: caret };
    }

    // Operate line-by-line across the touched range
    const effectiveEnd = (end > start && text[end - 1] === '\n') ? end - 1 : end;
    const nextNl = text.indexOf('\n', effectiveEnd);
    const blockEnd = nextNl === -1 ? text.length : nextNl;

    const before = text.slice(0, firstLineStart);
    const block = text.slice(firstLineStart, blockEnd);
    const after = text.slice(blockEnd);

    const lines = block.split('\n');
    let nextStart = start;
    let nextEnd = end;
    let offset = firstLineStart;

    const updatedLines = lines.map((line, idx) => {
        const lineLen = line.length;
        let outLine = line;
        let delta = 0;

        if (!shiftKey) {
            if (line.trim().length > 0 || lines.length === 1) {
                outLine = unit + line;
                delta = unit.length;
            }
        } else {
            let removeCount = 0;
            if (unit === '\t') {
                if (line.startsWith('\t')) {
                    removeCount = 1;
                } else {
                    const spaces = (line.match(/^ +/) || [''])[0];
                    removeCount = Math.min(spaces.length, 4);
                }
            } else if (line.startsWith('\t')) {
                removeCount = 1;
            } else {
                const spaces = (line.match(/^ +/) || [''])[0];
                removeCount = Math.min(spaces.length, unit.length);
            }
            if (removeCount > 0) {
                outLine = line.slice(removeCount);
                delta = -removeCount;
            }
        }

        if (delta !== 0) {
            if (idx === 0) {
                if (delta > 0) {
                    nextStart = start === firstLineStart ? start : start + delta;
                } else {
                    const removed = -delta;
                    nextStart = Math.max(firstLineStart, start - Math.min(removed, Math.max(0, start - firstLineStart)));
                }
            }
            const lineBoundary = offset + lineLen;
            if (end >= offset) {
                if (delta > 0) {
                    nextEnd += delta;
                } else {
                    const removed = -delta;
                    const maxOverlap = Math.min(removed, Math.max(0, end - offset));
                    nextEnd -= (end > lineBoundary ? removed : maxOverlap);
                }
            }
        }

        offset += lineLen + 1;
        return outLine;
    });

    const nextBlock = updatedLines.join('\n');
    const nextVal = before + nextBlock + after;
    nextStart = Math.max(0, Math.min(nextStart, nextVal.length));
    nextEnd = Math.max(nextStart, Math.min(nextEnd, nextVal.length));

    return {
        value: nextVal,
        selectionStart: nextStart,
        selectionEnd: nextEnd,
    };
}

/**
 * Inserts a newline preserving the current line's leading indentation.
 * Must ONLY be invoked when the keystroke inserts a newline (e.g. Shift+Enter in HTML mode,
 * or Enter in Markdown mode) so plain Enter in HTML mode keeps committing the block.
 *
 * @param {string} value
 * @param {number} selectionStart
 * @param {number} selectionEnd
 * @returns {{ value: string, selectionStart: number, selectionEnd: number }}
 */
export function applyNewlineAutoIndent(value, selectionStart, selectionEnd) {
    const text = typeof value === 'string' ? value : '';
    const start = Math.max(0, Math.min(selectionStart ?? 0, text.length));
    const end = Math.max(start, Math.min(selectionEnd ?? start, text.length));

    const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const beforeCaret = text.slice(lineStart, start);
    const leadingWs = (beforeCaret.match(/^[ \t]*/) || [''])[0];

    const insert = '\n' + leadingWs;
    const nextVal = text.slice(0, start) + insert + text.slice(end);
    const caret = start + insert.length;

    return {
        value: nextVal,
        selectionStart: caret,
        selectionEnd: caret,
    };
}

/**
 * Parses HTML tag attributes into an ordered array of { name, value, hasValue } entries.
 * Supports double-quoted, single-quoted, unquoted, and boolean attributes in any order.
 * @param {string} attrString
 * @returns {Array<{ name: string, value: string, hasValue: boolean }>}
 */
export function parseHtmlAttributes(attrString) {
    const attrs = [];
    if (!attrString || typeof attrString !== 'string') return attrs;

    const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = attrRegex.exec(attrString)) !== null) {
        const name = match[1];
        const rawVal = match[2] ?? match[3] ?? match[4];
        const hasValue = rawVal !== undefined;
        attrs.push({
            name: name.toLowerCase(),
            value: hasValue ? unescapeHtmlEntities(rawVal) : '',
            hasValue,
        });
    }
    return attrs;
}

/**
 * Serializes an attribute list back into an HTML attribute string (leading space if non-empty).
 * @param {Array<{ name: string, value: string, hasValue?: boolean }>} attrs
 * @returns {string}
 */
export function serializeHtmlAttributes(attrs) {
    if (!Array.isArray(attrs) || attrs.length === 0) return '';
    return attrs
        .map((attr) => {
            if (attr.hasValue === false) return ` ${attr.name}`;
            return ` ${attr.name}="${escapeHtml(attr.value ?? '')}"`;
        })
        .join('');
}

function pickBestMatch(matches, selectionStart, selectionEnd) {
    if (matches.length === 0) return null;
    if (selectionStart !== selectionEnd) {
        const overlapping = matches.find((m) => m.start < selectionEnd && m.end > selectionStart);
        if (overlapping) return overlapping;
    }
    const atCaret = matches.find((m) => m.start <= selectionStart && selectionStart <= m.end);
    if (atCaret) return atCaret;
    return matches[0];
}

/**
 * Finds an HTML <a>...</a> or Markdown [text](url) link in editor text around the caret/selection,
 * falling back to the first link in the block if none surrounds the caret.
 * @param {string} text
 * @param {string} mode - 'html' or 'markdown'
 * @param {number} [selectionStart=0]
 * @param {number} [selectionEnd=0]
 * @returns {object|null}
 */
export function findEditableLink(text, mode = 'html', selectionStart = 0, selectionEnd = 0) {
    if (!text || typeof text !== 'string') return null;

    if (mode === 'markdown') {
        const matches = [];
        const mdRegex = /(^|[^!])\[([^\]]*)\]\(([^)]*)\)/g;
        let m;
        while ((m = mdRegex.exec(text)) !== null) {
            const leadLen = m[1] ? m[1].length : 0;
            matches.push({
                mode: 'markdown',
                start: m.index + leadLen,
                end: m.index + m[0].length,
                text: m[2],
                href: m[3],
            });
        }
        return pickBestMatch(matches, selectionStart, selectionEnd);
    }

    const matches = [];
    const htmlRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = htmlRegex.exec(text)) !== null) {
        const attrs = parseHtmlAttributes(m[1]);
        const hrefAttr = attrs.find((a) => a.name === 'href');
        const innerHtml = m[2];
        const plainText = unescapeHtmlEntities(innerHtml.replace(/<[^>]+>/g, ''));
        matches.push({
            mode: 'html',
            start: m.index,
            end: m.index + m[0].length,
            attrs,
            href: hrefAttr ? hrefAttr.value : '',
            innerHtml,
            text: plainText,
        });
    }
    return pickBestMatch(matches, selectionStart, selectionEnd);
}

/**
 * Builds updated HTML or Markdown link text while preserving extra HTML attributes (e.g. class, target).
 * @param {object|null} existingMatch
 * @param {{ url: string, text?: string }} data
 * @param {string} [mode='html']
 * @returns {string}
 */
export function buildLinkMarkup(existingMatch, data, mode = 'html') {
    const url = (data?.url || '').trim();
    const label = data?.text ? data.text : url;

    if (mode === 'markdown') {
        return `[${label}](${url})`;
    }

    const extraAttrs = existingMatch?.attrs
        ? existingMatch.attrs.filter((a) => a.name !== 'href')
        : [];
    const attrs = [{ name: 'href', value: url, hasValue: true }, ...extraAttrs];

    // If user didn't modify plain text of a link that wrapped inner HTML (e.g. <b>Docs</b>), preserve innerHtml
    let inner = escapeHtml(label);
    if (
        existingMatch?.innerHtml &&
        existingMatch.innerHtml.includes('<') &&
        data?.text === existingMatch.text
    ) {
        inner = existingMatch.innerHtml;
    }

    return `<a${serializeHtmlAttributes(attrs)}>${inner}</a>`;
}

/**
 * Finds an HTML <img ...> or Markdown ![alt](src) image in editor text around the caret/selection,
 * falling back to the first image in the block if none surrounds the caret.
 * @param {string} text
 * @param {string} mode - 'html' or 'markdown'
 * @param {number} [selectionStart=0]
 * @param {number} [selectionEnd=0]
 * @returns {object|null}
 */
export function findEditableImage(text, mode = 'html', selectionStart = 0, selectionEnd = 0) {
    if (!text || typeof text !== 'string') return null;

    if (mode === 'markdown') {
        const matches = [];
        const mdRegex = /!\[([^\]]*)\]\(([^)]*)\)/g;
        let m;
        while ((m = mdRegex.exec(text)) !== null) {
            matches.push({
                mode: 'markdown',
                start: m.index,
                end: m.index + m[0].length,
                alt: m[1],
                src: m[2],
                width: '',
            });
        }
        return pickBestMatch(matches, selectionStart, selectionEnd);
    }

    const matches = [];
    const htmlRegex = /<img\b([^>]*?)\s*\/?>/gi;
    let m;
    while ((m = htmlRegex.exec(text)) !== null) {
        const attrs = parseHtmlAttributes(m[1]);
        const srcAttr = attrs.find((a) => a.name === 'src');
        const altAttr = attrs.find((a) => a.name === 'alt');
        const widthAttr = attrs.find((a) => a.name === 'width');
        matches.push({
            mode: 'html',
            start: m.index,
            end: m.index + m[0].length,
            attrs,
            src: srcAttr ? srcAttr.value : '',
            alt: altAttr ? altAttr.value : '',
            width: widthAttr ? widthAttr.value : '',
        });
    }
    return pickBestMatch(matches, selectionStart, selectionEnd);
}

/**
 * Builds updated HTML or Markdown image markup while preserving extra HTML attributes (e.g. class, loading).
 * @param {object|null} existingMatch
 * @param {{ src: string, alt?: string, width?: string }} data
 * @param {string} [mode='html']
 * @returns {string}
 */
export function buildImageMarkup(existingMatch, data, mode = 'html') {
    const src = (data?.src || '').trim();
    const alt = data?.alt ?? '';
    const width = (data?.width || '').trim();

    if (mode === 'markdown') {
        return `![${alt}](${src})`;
    }

    const extraAttrs = existingMatch?.attrs
        ? existingMatch.attrs.filter((a) => a.name !== 'src' && a.name !== 'alt' && a.name !== 'width')
        : [];
    const attrs = [
        { name: 'src', value: src, hasValue: true },
        { name: 'alt', value: alt, hasValue: true },
    ];
    if (width) {
        attrs.push({ name: 'width', value: width, hasValue: true });
    }
    attrs.push(...extraAttrs);

    return `<img${serializeHtmlAttributes(attrs)}>`;
}
