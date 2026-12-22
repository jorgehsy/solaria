# solaria

## Development

Trunk-based: `main` is the only long-lived branch; work goes in short branches merged back by pull request. No `develop`. Read `docs/agents/development.md` before branching, committing or releasing. The `solaria-dev` agent (`.claude/agents/solaria-dev.md`) implements work this way.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `jorgehsy/solaria`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
