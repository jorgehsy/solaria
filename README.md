<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="Solaria" width="389">
  </picture>
</p>

<p align="center">
  <strong>See your GitHub issues as a universe you can pan, zoom and watch change.</strong><br>
  <sub>Runs on your machine · Read-only · Built with React, PixiJS and the GitHub GraphQL API</sub>
</p>

<p align="center">
  <a href="https://github.com/jorgehsy/solaria/releases"><img src="https://img.shields.io/github/v/release/jorgehsy/solaria?label=version" alt="Version"></a>
  <a href="https://github.com/jorgehsy/solaria/actions/workflows/ci.yml"><img src="https://github.com/jorgehsy/solaria/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/jorgehsy/solaria" alt="MIT license"></a>
  <a href="https://github.com/sponsors/jorgehsy"><img src="https://img.shields.io/badge/sponsor-%E2%9D%A4-ea4aaa?logo=GitHub-Sponsors&logoColor=white" alt="Sponsor on GitHub"></a>
</p>

<p align="center">
  <img src="docs/media/hero.gif" alt="The demo Universe: three repos as Galaxies with Maps as Suns and issues as Planets. A new issue appears, a PR opens and merges, and a new Map is born while the Activity log fills up." width="900">
</p>

---

**Solaria** turns the issues and pull requests of your repos into a living star map. Each repo is a Galaxy. Each Map (an issue titled `Map: …` with sub-issues) is a Sun, and its sub-issues orbit it as Planets whose look tells you their state: to do, draft PR open, in review, blocked or done. When something changes on GitHub, you see it happen: a new issue, a PR that opens, a merge that closes an issue.

It is a local tool. A small server on `127.0.0.1` holds your token, reads GitHub and streams a snapshot to the browser. Solaria never writes to GitHub and there is nothing to install in your repos.

## Try it in one minute (no token)

Without a config file, Solaria shows a demo Universe (the fictional `acme` team), so you can look around before you add a token.

```sh
git clone https://github.com/jorgehsy/solaria.git
cd solaria
npm install -g corepack@latest && corepack enable && pnpm install
pnpm start
```

Then open <http://127.0.0.1:4747> and press `D` to play events: a new issue, a PR that opens, a merge, a new Map.

## What it does

- **Your repos as Galaxies.** Maps are Suns, sub-issues are Planets, issues with no Map float as Gas. Assignees ride along as Satellites.
- **States at a glance.** To do, Draft PR open, In review, Blocked and Done each have their own look. A Map shows its progress, like "3 of 8".
- **Live.** Solaria checks GitHub every minute while a tab is open. Each change plays as an animation (Rift, Comet, Supernova, Big Bang...) and lands in the Activity log.
- **Timeline of the last 3 hours.** Hover a marker to see what happened, click it to replay it on the map as it was then.
- **Search.** Press `/` and type `#123`, `repo#123` or part of a title; the camera flies there.
- **Many repos and owners.** Dozens of repos stay readable with Focus + Horizon, and each owner can use its own token.
- **Kind to your rate limit.** About 4 GraphQL points per repo per read. The polling interval stretches on its own to stay under 1,500 points an hour.
- **Honest when GitHub fails.** The last good data stays on screen, marked stale, with the reason drawn in space.

<table align="center">
  <tr>
    <td align="center" width="50%"><img src="docs/media/universe.jpg" alt="The demo Universe: acme/api, acme/web and acme/mobile as Galaxies, with Maps such as Email alerts and Dark mode orbited by their issues." width="100%"><br><sub>Three repos, four Maps</sub></td>
    <td align="center" width="50%"><img src="docs/media/many-repos.jpg" alt="Thirty fleet repos laid out as small Galaxies with their open issue counts." width="100%"><br><sub>Thirty repos at once</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="docs/media/hover.jpg" alt="A hover card over an issue: acme/web #20, Sort the sidebar, To do, with an Open on GitHub link." width="100%"><br><sub>Hover any Planet for its card</sub></td>
    <td align="center" width="50%"><img src="docs/media/timeline.jpg" alt="The 3-hour timeline with a marker hovered, listing a Flare, a Supernova, a Comet and a Rift, with Click to replay." width="100%"><br><sub>The 3-hour timeline</sub></td>
  </tr>
</table>

## Use it with your repos

Needs Node 22.12 or newer.

```sh
npm install -g corepack@latest && corepack enable && pnpm install   # older bundled corepack has stale signing keys
cp .env.example .env                                  # then put your token in GITHUB_TOKEN
cp solaria.config.example.json solaria.config.json    # then list your repos as owner/repo
pnpm start
```

`pnpm start` builds the web app once and serves it at `http://127.0.0.1:4747` (`PORT` changes the port). The server only listens on `127.0.0.1` and never opens the browser.

- **Token**: a fine-grained, read-only token with Issues read and Pull requests read is enough. Add Actions read to see the black holes (the checks of open pull requests, live, just outside each Galaxy). Repos of another owner can use their own `GITHUB_TOKEN_<OWNER>` (owner in capitals, `-` as `_`), which wins over `GITHUB_TOKEN` for that owner. The startup log prints which variable each repo uses (`owner/repo → GITHUB_TOKEN_ACME`), never the token.
- **Config**: `solaria.config.json` is exactly `{ "repos": ["owner/repo", ...] }`. A broken file stops the server with the exact problem. Without the file, Solaria shows the demo Universe.
- **Polling**: Solaria asks GitHub every 60 s while a browser tab is open and every 5 min otherwise, slowing down when under 20% of the hourly budget is left or when many repos would spend more than 1,500 GraphQL points an hour. If GitHub fails, the last good data stays on screen, marked stale.

What your repos and issues must follow for Solaria to show them as expected (Maps, blocked issues, PR links): [docs/repo-requirements.md](docs/repo-requirements.md).

### Keys

| Key | What it does |
| --- | --- |
| `/` | Search for an issue or Map |
| `P` | Auto tour on or off |
| `C` | Show or hide note cards |
| `D` | Demo panel: play events by hand |
| `0` | Recenter |
| `F` | Full screen |
| `Esc` | Leave a replay and go back to now; also closes search, full screen and the demo panel |

Mouse wheel or pinch zooms; drag to pan.

## Privacy

- Your token stays in `.env` on your machine. Only the local server reads it; it never reaches the browser (see [ADR 0001](docs/adr/0001-local-server-holds-github-token.md)).
- Solaria talks to `api.github.com` and nothing else. No analytics, no telemetry.
- It only reads. It never writes to GitHub.

## For developers

| Command | What it does |
|---|---|
| `pnpm dev` | Server on `127.0.0.1:4747` and Vite on `http://127.0.0.1:5173` |
| `pnpm lint` | ESLint over the whole repo |
| `pnpm typecheck` | TypeScript in every workspace |
| `pnpm test` | Vitest (`packages/contract`, `packages/universe`, `apps/server`) |
| `pnpm e2e` | Playwright against the built app |
| `pnpm --filter @solaria/server smoke` | Reads one real repo (`SMOKE_REPO`, needs `GITHUB_TOKEN`) with the server's query; CI runs it |

Test-only variables: `SOLARIA_DIR` (folder holding `.env` and `solaria.config.json`), `GITHUB_API_URL` (GraphQL base, pointed at `e2e/fake-github.ts` in e2e) and `SOLARIA_POLL_MS` (fast poll interval).

Layout: `apps/server` (Express), `apps/web` (React + Vite, PixiJS canvas in `src/scene`), `packages/contract` (zod schemas), `packages/universe` (pure model: diff, layout, demo), `packages/config` (shared tsconfig and ESLint). The build spec is [docs/spec.md](docs/spec.md); names are in [GLOSSARY.md](GLOSSARY.md); where code lives is in [ARCHITECTURE.md](ARCHITECTURE.md).

### Versions and releases

Versions follow [SemVer](https://semver.org/). The changes of each version are in [CHANGELOG.md](CHANGELOG.md).

- **CI** (`.github/workflows/ci.yml`): on every push to `main` and every PR it runs lint, types, tests, a smoke read of the real GitHub API and the browser checks.
- **Release** (`.github/workflows/release.yml`): when a `v*` tag is pushed it checks again, builds and creates the GitHub release with automatic notes and two files (source code and the built web app).

To publish a new version, set `version` in the root `package.json`, move the `Unreleased` notes in `CHANGELOG.md` under the new version, then:

```sh
git commit -am "Release v1.0.1"
git tag v1.0.1
git push --follow-tags
```

## Contributing

Welcome! Open an issue with what you found or what you would like. If you send a pull request, read [CONTRIBUTING.md](CONTRIBUTING.md) and run `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` first.

## Support the project

If Solaria is useful to you, you can support it with [GitHub Sponsors](https://github.com/sponsors/jorgehsy), with any amount, once or every month. A star on the repository also helps. Bug reports, ideas and pull requests are welcome too: see [Contributing](#contributing).

<p align="center">
  <a href="https://github.com/sponsors/jorgehsy"><img src="https://img.shields.io/badge/Sponsor_Solaria-%E2%9D%A4-ea4aaa?style=for-the-badge&logo=GitHub-Sponsors&logoColor=white" alt="Sponsor Solaria on GitHub"></a>
</p>

### Sponsors

Thank you to the people who keep Solaria going. Any amount helps, once or every month.

*No sponsors yet. [Be the first!](https://github.com/sponsors/jorgehsy)*

<!-- Add sponsors as: - [Name](https://github.com/username) -->

## More

[ARCHITECTURE.md](ARCHITECTURE.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[MIT](LICENSE) © 2026 Solaria contributors.
