# Block Editor (`<block-editor>`)

Interactive CMS authoring Web Component turning marked `<block-editor>` containers on a page into role-aware rich-text, markdown, code, media, and Social Post composers.

## Roles & Modes

- **Editor / Admin Mode**: Block selection, slash commands, inline rich formatting, media insertion via `<woosh-asset-uploader>`, and undo/redo history stacks.
- **Social Mode**: Dedicated single-`<pre>` post composer with hero image, attachment list, and automatic `<head>` / `BreadcrumbList` metadata synchronization.

## Events

- **Listens**: `woosh:edit-mode-change`, `woosh:edit-role-change`, `woosh:before-save`, `woosh:close-overlays`
- **Fires**: `input`, `woosh:content-dirty`, `woosh:undo-state-changed`, `woosh:open-asset-uploader`

## Standalone Import

```html
<script type="module" src="/_WOOSH_/CMS/plugins/block-editor/BlockEditor.js"></script>
<block-editor id="woosh-editable-content"></block-editor>
```
