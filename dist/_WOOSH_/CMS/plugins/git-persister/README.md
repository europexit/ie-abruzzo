# Git Persister (`<woosh-git-persister>`)

Headless CMS plugin for atomic single-commit Git repository persistence via Git Worker:
- Defaults to disabled (`enabled: false`, `useOnPersist: false`) so no publishing target runs until explicitly configured.
- Advertises readiness to the publish checklist via `woosh:query-publish-targets` and commits batches via `woosh:publish-batch-target` or `woosh:persist-commit`.

## Events

- **Listens**: `woosh:query-publish-targets`, `woosh:persist-commit`, `woosh:publish-batch-target`
