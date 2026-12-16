# Form Editor (`<form-editor>`)

Interactive inspector and visual form builder for `<form data-woosh-form>` elements:
- Lists marked and unmarked HTML `<form>` elements on the active page.
- Adds, reorders, duplicates, deletes, and configures input/select/textarea fields and HTML5 validation rules (`pattern`, `minlength`, `maxlength`, `min`, `max`, `step`).
- Persists undo/redo history per form and notifies the engine toolbar of unsaved mutations.

## Events

- **Listens**: `woosh:open-form-editor`, `woosh:close-overlays`
- **Fires**: `woosh-form-change`, `woosh-form-editor-open`, `woosh-form-editor-close`
