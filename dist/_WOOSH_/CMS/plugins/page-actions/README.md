# Page Actions (`<woosh-page-actions>`)

Manages document lifecycle modals and commands outside the core toolbar shell: creating draft pages, cloning templates with automatic `rel="up"` and `BreadcrumbList` derivation, importing external HTML documents, downloading clean static HTML, saving block-editor snapshots, and staging page deletions in OPFS.

## Events

- **Listens**: `woosh:open-page-creator`, `woosh:trigger-import`, `woosh:trigger-download`, `woosh:trigger-delete`, `woosh:open-snapshot-modal`, `woosh:close-overlays`
- **Fires**: `woosh:before-create-page`, `woosh:after-create-page`, `woosh:before-import`, `woosh:before-download`, `woosh:after-download`, `woosh:before-delete`, `woosh:after-delete`, `woosh:delete-file`, `woosh:flash`
