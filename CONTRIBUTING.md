# Contributing to RustGrip

Thanks for your interest! Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Bugs and ideas**: open an [issue](https://github.com/yazouv/rustgrip/issues/new/choose) first, so we can agree
  on the approach before you spend time on code.
- **Security problems**: don't open a public issue, see [SECURITY.md](SECURITY.md).
- Be kind: this project follows a [code of conduct](CODE_OF_CONDUCT.md).

## Setting up

Prerequisites: Rust (stable), Node 20+, and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) of your OS (WebKitGTK on Linux).

```bash
npm install
npm run tauri dev
```

To work on the UI only, `npm run dev` serves it at http://localhost:1420 with a mocked backend and demo data,
with no database needed.

## Checks

The CI runs these on every pull request, and they must all pass before a merge. Running them locally first saves
a round trip:

```bash
npm run typecheck
npm test
npm run build
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

Tests that need a real database server only run when their environment variables name one: see
[Tests against real servers](docs/development.md#tests-against-real-servers).

## Pull requests

- Branch from `master` and open the pull request against `master`. Contributors with write access push their
  branch to this repository; others open it from a fork.
- Keep a pull request to one change. Add tests for new behaviour and bug fixes.
- **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org/): `feat: ...`, `fix: ...`,
  `docs: ...`, `refactor: ...`, `test: ...`, `chore: ...`, `ci: ...`. Releases are built from them by
  release-please: `feat:` makes a minor release, `fix:` a patch, `feat!:` (or `BREAKING CHANGE:`) a major one,
  and the commit's subject becomes its changelog line.
- UI text goes through `t()`. Add its translation to the same file in every language folder of `src/i18n/`
  (`fr`, `es`, `de`, `it`): a test checks that each language has the same entries as French, with the same
  placeholders.
- GitHub Actions in workflows are pinned to a full commit SHA, with the version in a comment.

`master` is protected: every change goes through a pull request, which needs a review from a code owner and a
green CI.

## License

By contributing, you agree that your contributions are licensed under the same terms as the project:
[Apache-2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT), at the user's option.
