# Pipelines come from the GitHub Actions REST API, on their own fast channel

Solaria shows which stage the checks of an open pull request are in, live: a small black hole just outside the repo's Galaxy, and the detail in the hover card. ADR 0002 said signals come from issues and pull requests only. This ADR overrides it for one thing: GitHub Actions runs of open pull requests. Branch, commit and label signals stay out.

We read `GET /repos/{r}/actions/runs?event=pull_request` and `GET /repos/{r}/actions/runs/{id}/jobs`. Jobs that run on other providers' machines (Blacksmith, for example) are ordinary GitHub Actions jobs and appear there too, so no second provider is needed. We chose REST here, unlike ADR 0006, because an ETag request answered `304` costs no rate limit (checked live on 2026-12-22), so asking every few seconds is cheap. Webhooks would be more immediate, but a local tool has no public address.

## How they are drawn

One black hole per open pull request whose checks are running or waiting, in space the layout keeps free around its repo's Galaxy, so it never covers issues, Suns or labels of any Galaxy. It swallows dust all the while: blue while running; orange with two jets when failed, so the failure does not rely on colour alone. When everything passes it shrinks and disappears, and checks that had already passed show nothing. When a Galaxy has more pull requests with checks than free spots, the last black hole stands for several. Hovering or tapping it opens the card with stages, time and the failed step; an issue's hover card also lists the pipelines of the pull requests that close it. A replay of the past shows none.

Rings around Planets were tried first and rejected: they read as a loading spinner and crowded the Maps. Three placements were then compared on the local branch `prototype/black-holes` (Galaxy edge, one large black hole per Galaxy, screen edge). The Galaxy edge won because it shows which pull request failed.

## Consequences

- Pipelines travel in their own SSE event (`pipelines`), apart from the snapshot: they change every few seconds, are never diffed into Events and never enter the timeline.
- A failed pipeline stays 30 minutes after its run ended, even if its pull request is merged or closed meanwhile, and the server keeps it for that long. This only covers failures Solaria saw while the pull request was open, and a server restart forgets them. A newer run of the same workflow on the open pull request replaces it.
- The server asks every 5 s while a pipeline runs and every 10 s otherwise, only while a browser is connected and only for repos with open pull requests.
- The token also needs Actions read. Without it Solaria works as before, with no black holes, and the server log says which permission is missing.
- A run is matched to its pull request by head repository and branch, because GitHub's `pull_requests` list on a run can be empty.
- GitHub lists a job only once it can start, so stages still to come are filled in from the last successful run of the same workflow. They, and the time left, are estimates.
- REST and GraphQL have separate hourly budgets; the pipeline reader backs off on its own.
