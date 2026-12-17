## What and why

<!-- What this pull request changes, and why. Link the issue it closes: "Closes #123". -->

## How it was checked

<!-- Tests added or changed, and anything checked by hand (which database, which OS). -->

## Checklist

- [ ] Commit messages follow Conventional Commits (`feat: ...`, `fix: ...`): they become the changelog lines (checked by the CI)
- [ ] Tests cover the change
- [ ] `npm run typecheck`, `npm test`, `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` pass locally
- [ ] New UI text goes through `t()`, translated in every language of `src/i18n/`
- [ ] No secrets, credentials or private data in the code, tests or screenshots
