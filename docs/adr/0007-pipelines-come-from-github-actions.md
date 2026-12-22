# Pipelines come from the GitHub Actions REST API, on their own fast channel

Solaria shows which stage the checks of an open pull request are in, live: a Ring around the Planet the pull request closes, and the detail in the hover card. ADR 0002 said signals come from issues and pull requests only. This ADR overrides it for one thing: GitHub Actions runs of open pull requests. Branch, commit and label signals stay out.

We read `GET /repos/{r}/actions/runs?event=pull_request` and `GET /repos/{r}/actions/runs/{id}/jobs`. Jobs that run on other providers' machines (Blacksmith, for example) are ordinary GitHub Actions jobs and appear there too, so no second provider is needed. We chose REST here, unlike ADR 0006, because an ETag request answered `304` costs no rate limit (checked live on 2026-12-22), so asking every few seconds is cheap. Webhooks would be more immediate, but a local tool has no public address.

## Consequences

- Pipelines travel in their own SSE event (`pipelines`), apart from the snapshot: they change every few seconds, are never diffed into Events and never enter the timeline.
- The server asks every 5 s while a pipeline runs and every 10 s otherwise, only while a browser is connected and only for repos with open pull requests.
- The token also needs Actions read. Without it Solaria works as before, with no Rings, and the server log says which permission is missing.
- A run is matched to its pull request by head repository and branch, because GitHub's `pull_requests` list on a run can be empty.
- GitHub lists a job only once it can start, so stages still to come are filled in from the last successful run of the same workflow. They, and the time left, are estimates.
- REST and GraphQL have separate hourly budgets; the pipeline reader backs off on its own.
