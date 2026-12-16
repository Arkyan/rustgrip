## What and why

<!-- What this pull request changes, and why. Link the issue it closes: "Closes #123". -->

## How it was checked

<!-- Tests added or changed, and anything checked by hand (which database, which OS). -->

## Checklist

- [ ] The title follows Conventional Commits (`feat: ...`, `fix: ...`): it becomes the changelog line
- [ ] Tests cover the change
- [ ] `npm run typecheck`, `npm test`, `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` pass locally
- [ ] New UI text goes through `t()`, with its French translation
- [ ] No secrets, credentials or private data in the code, tests or screenshots
