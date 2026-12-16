# SEO Auditor Adapter (`<woosh-seo-auditor>`)

WOOSH Adapter Plugin binding the standalone vanilla `<seo-auditor>` component to engine lifecycle events (`woosh:edit-mode-change`, `woosh:after-save`).

## Dependencies

- `vanilla-seo-auditor` (`plugins/vanilla/seo-auditor/SeoAuditor.js`)

## Events

- **Listens**: `woosh:edit-mode-change`, `woosh:after-save`

## Usage

```html
<seo-auditor></seo-auditor>
<!-- or directly: -->
<woosh-seo-auditor></woosh-seo-auditor>
```
