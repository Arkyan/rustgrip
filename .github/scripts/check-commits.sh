#!/usr/bin/env bash
# Checks that every commit in BASE..HEAD (merge commits aside) follows Conventional Commits:
#   type(scope)!: subject
# The types are the ones release-please and the changelog know. A `git revert` subject
# (Revert "...") is accepted too.
set -euo pipefail

base="$1"
head="$2"
types='feat|fix|perf|refactor|docs|style|test|build|ci|chore|revert'
pattern="^(${types})(\([A-Za-z0-9._/ -]+\))?!?: [^ ].*"

bad=0
count=0
while IFS= read -r line; do
  sha="${line%% *}"
  subject="${line#* }"
  count=$((count + 1))
  if [[ "$subject" =~ $pattern ]] || [[ "$subject" =~ ^Revert\ \".+\"$ ]]; then
    continue
  fi
  bad=$((bad + 1))
  echo "::error title=Commit message::${sha:0:7} \"${subject}\" doesn't follow Conventional Commits"
done < <(git log --no-merges --format='%H %s' "${base}..${head}")

if [ "$bad" -gt 0 ]; then
  cat <<'MSG'

Commit subjects must look like `type(scope): subject`, `type: subject` or `type!: subject`
(a breaking change), with one of these types:
  feat fix perf refactor docs style test build ci chore revert
e.g. `feat: format SQL in the console`, `fix(redis): the TTL counts down`.
release-please builds the changelog and picks the version from them: `feat` is a minor
release, `fix` a patch, `!` a major one.

To fix them: `git rebase -i` and `reword` the commits above, then push with --force-with-lease.
See CONTRIBUTING.md.
MSG
  exit 1
fi
echo "${count} commit(s) checked, all follow Conventional Commits."
