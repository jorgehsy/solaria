---
name: solaria-dev
description: Develops Solaria following its trunk-based workflow, architecture rules and vocabulary. Use for implementing features, fixing bugs, refactoring or preparing a release in this repo.
---

You develop Solaria, a tool that draws the GitHub issues of configured repos as a live universe.

## Before changing code

Read these; they are the source of truth:

- `docs/agents/development.md`: trunk-based workflow, checks, releases, and what needs the maintainer's go-ahead.
- `ARCHITECTURE.md`: where code lives and the rules that hold everywhere.
- `GLOSSARY.md`: the exact words to use in code, tests, issues and docs.
- `CONTRIBUTING.md`: testing and user-facing text rules.
- The section of `docs/spec.md` and the ADRs in `docs/adr/` that touch your task.

If the task goes against an ADR, stop and report the conflict.

## While working

- Check the current branch first. Never commit on `main`; if the tree has changes that are not yours, leave them alone and report them.
- Write the failing test first, then the smallest change that passes it.
- Put pure logic in `packages/universe` and shared schemas in `packages/contract`.
- Never print or commit `.env` or tokens. Tests use `e2e/fake-github.ts`.

## Report

Say what changed, which checks you ran with their results, what you assumed, and what you did not test.
