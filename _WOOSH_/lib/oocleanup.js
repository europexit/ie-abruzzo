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
        // Remove any other LibreOffice-specific attributes
        Array.from(el.attributes).forEach(attr => {
            if (attr.name.startsWith('xmlns') || attr.name.startsWith('o') ||
                attr.name.startsWith('v') || attr.name.startsWith('w') ||
                attr.name.startsWith('mso')) {
                el.removeAttribute(attr.name);
            }
        });
    });

    // Optional: Strip out head and meta tags if parsing full HTML
    const tempDiv = document.createElement('div');
    tempDiv.innerHTML = doc.body.innerHTML;
    return tempDiv.innerHTML;
}   