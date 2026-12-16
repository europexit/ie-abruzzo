# Theme Switcher (`<theme-switcher>`)

Zero-build vanilla toggle button that flips `document.documentElement.dataset.theme` between `"light"` and `"dark"` and persists `{ "theme": ... }` inside `localStorage["site-theme"]`.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/theme-switcher/ThemeSwitcher.js"></script>
<theme-switcher default-icon theme-change-event></theme-switcher>
```
