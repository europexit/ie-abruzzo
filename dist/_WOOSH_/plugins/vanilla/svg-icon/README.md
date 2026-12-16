# SVG Icon (`<svg-icon>`)

Zero-build vanilla custom element that fetches an external `.svg` asset, deduplicates requests across the page, forwards `aria-label` / CSS classes, and replaces itself with an inline `<svg>`.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/svg-icon/SvgIcon.js"></script>
<svg-icon src="/_WOOSH_/ionicons/svg/save.svg" class="icon"></svg-icon>
```
