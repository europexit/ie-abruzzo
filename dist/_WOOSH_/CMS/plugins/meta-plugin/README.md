# Page Meta & SEO (`<woosh-meta-plugin>`)

Role-aware modal orchestrator for editing page metadata in WOOSH CMS:
- **Editor Mode**: Guided metadata form covering title, description, canonical/up links, keywords, OpenGraph tags, language, and Autofill hints without exposing raw `<script>`/`<style>` injection.
- **Admin Mode**: Mounts the full `<woosh-head-editor>` inspector inside the modal.
- Also displays online sitemap conflict resolution prompts when remote updates are detected on local saves.

## Events

- **Listens**: `woosh:open-meta-editor`, `woosh:edit-role-change`, `woosh:online-conflict`, `woosh:close-overlays`
- **Fires**: `woosh:content-dirty`, `woosh:meta-updated`, `woosh:flash`
