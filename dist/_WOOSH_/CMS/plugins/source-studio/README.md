# Source Studio (`<woosh-source-studio>`)

Admin-only unified code studio Web Component for editing full `<body>` markup, linked or inline CSS stylesheets, `<include-html>` shared fragments, arbitrary site text files, and staged OPFS/Cache/Folder storage entries.

## Events

- **Listens**: `woosh:open-source-studio`, `woosh:edit-role-change`, `woosh:close-overlays`
- **Fires**: `woosh:content-dirty`, `woosh:body-source-updated`, `woosh:fragment-updated`, `woosh:css-updated`, `woosh:pending-updated`, `woosh:flash`

## Features

- Inline Admin hover triggers anchored directly to editable regions, stylesheets, and fragments.
- Structural body validation, word-wrap toggle, and storage explorer across OPFS, SW Cache, and File System API handles.
