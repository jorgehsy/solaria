# Changelog

All notable changes to Solaria. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Rings: a Planet whose open pull request has checks running shows a Ring with one segment per stage, updated every few seconds. Hover it to see the stage and step it is in, how long it has taken, how long it usually takes and what failed. Works with any runner GitHub Actions uses. The token needs Actions read for it; without it everything else works as before.
- Demo panel (key D): Pipeline and Failed pipeline buttons run a simulated pipeline on an open pull request, in the demo Universe or on your own data.

## [1.0.0] - 2026-11-28

### Added

- Repo ready for sponsors and promotion: logo, README with demo GIF and screenshots, Sponsor button (`.github/FUNDING.yml`), issue and PR templates, and a release workflow that publishes a GitHub release when a `v*` tag is pushed.
- First version (v1), built in nine slices (#17):
  - Demo Universe (`acme`, 3 Galaxies, 4 Maps) that runs in the browser when `solaria.config.json` is missing (#18).
  - Config and token loading: `solaria.config.json`, `GITHUB_TOKEN` and per-owner `GITHUB_TOKEN_<OWNER>`, no fallback between them (#19).
  - Live data from GitHub over one GraphQL query per repo, a shared poller (60 s with a browser open, 5 min without) and a server-sent snapshot stream (#20).
  - Reading rules: Maps as Suns, Planets with states (Done, In review, Blocked, Draft PR open, To do), Satellites for assignees, closed PRs (#21).
  - Several owners, External Planets and plain-text refs for repos outside the config (#22).
  - Events with animations, one every 1.5 s, an Activity log, and a quiet redraw after a gap of over 10 minutes (#23).
  - Error and empty states drawn in space: universe-wide cards, ghost Galaxies, dimmed stale data (#24).
  - Focus + Horizon layout for many repos (#25).
  - Finish: copy-deck test, hourly points budget for the poller, smoke test against the real GitHub API in CI, license and repo docs (#26).

- Timeline of the last 3 hours, top centre: a marker per event, hover shows it, a click replays it on the map as it was then (Esc goes back to now). The server keeps the Universes that changed in the last 3 hours (`GET /api/history`) so the timeline survives a reload.

### Fixed

- Pinch and ctrl+wheel zoom no longer fall through to the browser's page zoom (which blurred the text) over labels, UI panels, at the zoom limits, or on Safari trackpads.

[Unreleased]: https://github.com/jorgehsy/solaria/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/jorgehsy/solaria/releases/tag/v1.0.0
