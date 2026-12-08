/**
 * @file oocleanup.js
 * @description Sanitizes HTML exported from LibreOffice / Microsoft Office.
 * @license AGPL-3.0-only
 */

export function cleanLibreOfficeHTML(htmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlString, 'text/html');

    // Remove unwanted attributes from specific elements
    const elements = doc.body.querySelectorAll('*');
    elements.forEach(el => {
        // Remove inline styles, classes, IDs, and language attributes
        el.removeAttribute('style');
        el.removeAttribute('class');
        el.removeAttribute('id');
        el.removeAttribute('lang');
        el.removeAttribute('align');
        // Remove any other LibreOffice/MS-Office namespace attributes
        Array.from(el.attributes).forEach(attr => {
            const name = attr.name.toLowerCase();
            if (
                name.startsWith('xmlns') ||
                name.startsWith('o:') ||
                name.startsWith('v:') ||
                name.startsWith('w:') ||
                name.startsWith('mso')
            ) {
                el.removeAttribute(attr.name);
            }
        });
    });

    // Optional: Strip out head and meta tags if parsing full HTML
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = doc.body.innerHTML;
    return tempDiv.innerHTML;
}   