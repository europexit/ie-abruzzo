# Sitemap Editor (`<sitemap-editor>`)

Visual sitemap organizer and navigator editor for WOOSH CMS:
- Displays active pages grouped by directory hierarchy or sequential reading order.
- Moves individual pages or whole subdirectories, moves removed entries safely to drafts, and resuscitates draft/unlisted pages.
- Reindexes from `sitemap.xml` and regenerates `sitemap.html`, `sitemap.xml`, and `feed.xml` in user-defined sequence.

## Events

- **Listens**: `woosh:open-sitemap-editor`, `woosh:close-overlays`
- **Fires**: `woosh:sitemap-generated`, `sitemap-updated`
