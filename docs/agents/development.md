# How Solaria is developed

Solaria uses **trunk-based development**. `main` is the trunk and the only long-lived branch. There is no `develop`, and there are no release branches.

## The loop

1. Start from a fresh trunk: `git fetch origin && git switch -c <type>/<short-name> origin/main`. Types: `feat`, `fix`, `chore`, `docs`.
2. Make one small change, test-first. Aim to merge within a day or two; if it will take longer, split it into slices that each leave `main` working.
3. Run the checks below.
4. Open a pull request against `main`, filling in `.github/pull_request_template.md`. Link the issue with `Closes #N`.
5. Merge when CI is green, then delete the branch. If `main` moves first, bring it into the branch before merging.

`main` must always be releasable. If it breaks, fixing or reverting comes before any new work. Unfinished work may land only if users cannot reach it.

`prototype/*` and `research/*` branches are the exception: they are throwaway references linked from `docs/spec.md`. Never merge them, and do not delete them while they are linked.

## Checks

```sh
pnpm lint && pnpm typecheck && pnpm test
pnpm e2e   # when something on screen changed
```

CI runs all of these, plus a smoke test against the real GitHub API, on every pull request and every push to `main`.

Use `pnpm` only. A `package-lock.json` means someone ran `npm install` by mistake.

## Releases

A release is a tag on `main`:

1. In a normal pull request, set `version` in the root `package.json` and move the `Unreleased` lines in `CHANGELOG.md` under the new version.
2. After it merges, tag that commit on `main` as `vX.Y.Z` and push the tag. `.github/workflows/release.yml` publishes the release and fails if the tag and `package.json` differ.

A hotfix is a normal short branch from `main` followed by a patch release.

## What needs the maintainer's go-ahead

Agents may branch, commit and run checks. Pushing, opening or merging a pull request, tagging a release and deleting remote branches each need the maintainer to ask for it.
