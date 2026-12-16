# Copyable Field (`<copyable-field>`)

Standalone zero-build vanilla Web Component that renders read-only text inside a resizable textarea with a one-click clipboard copy button.

## Standalone Usage

```html
<script type="module" src="/_WOOSH_/plugins/vanilla/copyable-field/CopyableField.js"></script>
<copyable-field>npm run test</copyable-field>
```

## Events

- `copyable-field:copied` — Dispatched on success with `detail: { text }`.

## CSS Custom Properties

- `--background` (default `#f9f9f9`)
- `--border` (default `1px solid #ccc`)
