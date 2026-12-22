/**
 * A tiny stand-in for GitHub's GraphQL API and the two GitHub Actions REST reads, for end-to-end tests. Solaria's server is started with
 * GITHUB_API_URL pointing here. Tests change the open issues with POST /__issues.
 * `acme/maps` is a repo for the reading rules (slice 4): a Map, closed children, blockers, PRs, assignees.
 * Tests replace a repo's issues and PRs with POST /__repo, and put the seed back with `{ repo, reset: true }`.
 * Several owners (slice 5): `acme/fleet`, `globex/core` and `umbrella/lab` each accept one token only
 * (`tokens` below) and answer 401 to any other; GET /__seen lists the tokens each repo was sent.
 * Make a repo fail with POST /__mode { repo, mode } (401, 403, 404, rate limit or a dropped connection).
 *
 * Actions: GET /repos/{o}/{r}/actions/runs and /repos/{o}/{r}/actions/runs/{id}/jobs, with an ETag and
 * `304` for If-None-Match. A repo with no runs answers an empty list. POST /__runs { repo, runs } replaces
 * a repo's runs (`denied: true` instead answers 403, a token without Actions read). A run is
 *   { id, branch, workflow?: "CI", workflowId?, number?: id, attempt?: 1, headRepo?: repo | null,
 *     status?: "completed", conclusion?, startedAt?, updatedAt?, jobs?: Job[] }
 * and a job is { name, status?, conclusion?, startedAt?, completedAt?, steps?: (name | { name, status?, conclusion? })[] }.
 * `status` and `conclusion` use GitHub's words; a completed one without `conclusion` succeeded, and a step
 * takes its job's `status` unless it says its own. Times are ISO strings; by default a run or job started
 * 60 s before the POST and ended at it. An open PR in /__repo may set `headRefName` (default `pr-<number>`)
 * and `headRepo` (default the same repo, null for a deleted fork). `/__repo { reset: true }` drops the runs too.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";

interface Ref { repo?: string; number: number }
interface Kid extends Ref { title: string; closed?: boolean }
interface Issue { number: number; title: string; assignees?: string[]; body?: string; blockedBy?: (Ref & { closed?: boolean })[]; kids?: Kid[] }
interface Pr { number: number; title: string; draft?: boolean; merged?: boolean; closes?: Ref[]; headRefName?: string; headRepo?: string | null }
interface Step { name: string; status?: string; conclusion?: string }
interface Job { name: string; status?: string; conclusion?: string; startedAt?: string; completedAt?: string; steps?: (string | Step)[] }
interface Run {
  id: number; branch: string; workflow?: string; workflowId?: number; number?: number; attempt?: number; headRepo?: string | null;
  status?: string; conclusion?: string; startedAt?: string; updatedAt?: string; jobs?: Job[];
}
const repos = new Map<string, Issue[]>([
  ["acme/web", [
    { number: 1, title: "Sort the sidebar" },
    { number: 2, title: "Empty-state text", assignees: ["alice"] },
  ]],
  ["acme/maps", [
    { number: 1, title: "Map: Launch", assignees: ["dana"], kids: [
      { number: 2, title: "Write the launch post" }, { number: 3, title: "Pick a date" }, { number: 4, title: "Book the venue", closed: true },
      { number: 5, title: "Print badges" }, { number: 7, title: "Send invites" }, { number: 8, title: "Map: Not a Planet" },
    ] },
    { number: 2, title: "Write the launch post", assignees: ["alice", "bob", "carol"] },
    { number: 3, title: "Pick a date", body: "Context first.\nBlocked by: #6" },
    { number: 5, title: "Print badges", blockedBy: [{ number: 6 }] },
    { number: 6, title: "Budget sign-off" },
    { number: 7, title: "Send invites" },
    { number: 8, title: "Map: Not a Planet" },
  ]],
  ["acme/fleet", [
    { number: 1, title: "Map: Release", kids: [
      { number: 2, title: "Cut the branch" }, { repo: "globex/core", number: 3, title: "Ship the SDK" }, { repo: "other/lib", number: 4, title: "Upstream fix" },
    ] },
    { number: 2, title: "Cut the branch", body: "Blocked by: other/lib#9" },
  ]],
  ["globex/core", [
    { number: 3, title: "Ship the SDK" },
    { number: 5, title: "Rename the package" },
  ]],
  ["umbrella/lab", [{ number: 1, title: "Never read" }]],
  // errors.spec.ts: errs/docs is the did-you-mean for errs/dcos, so it must exist before the first poll.
  ["errs/docs", [{ number: 1, title: "Write the guide" }]],
]);
/** Repos that accept one token only, as in `e2e/fixtures/owners/.env`. */
const tokens = new Map([["acme/fleet", "main-token"], ["globex/core", "globex-token"], ["umbrella/lab", "umbrella-token"]]);
const seen = new Map<string, Set<string>>();
/** Open pull requests per repo, and the closed ones (newest first). */
const prs = new Map<string, Pr[]>([
  ["acme/maps", [{ number: 20, title: "Draft the post", draft: true, closes: [{ number: 2 }] }, { number: 21, title: "Invite list", closes: [{ number: 7 }] }]],
]);
const closedPrs = new Map<string, Pr[]>([
  ["acme/maps", [{ number: 19, title: "Venue contract", merged: true, closes: [{ number: 4 }] }]],
]);

/** Workflow runs per repo, with the times of the POST that set them so their ETag holds still. */
const runs = new Map<string, { at: number; denied: boolean; runs: Run[] }>();
const seed = structuredClone({ repos: [...repos], prs: [...prs], closedPrs: [...closedPrs] });

const T = "2026-11-20T10:00:00Z";
const url = (repo: string, kind: string, n: number) => `https://github.com/${repo}/${kind}/${n}`;
const ref = (here: string) => (r: Ref) => ({ number: r.number, repository: { nameWithOwner: r.repo ?? here } });
const refs = (here: string, rs: Ref[] = []) => ({ nodes: rs.map(ref(here)) });

type Mode = "ok" | "401" | "403" | "404" | "rate" | "network";
const modes = new Map<string, Mode>();
/** Repos of the `fleet` owner (the 30-repo fixture) answer with a few open issues each, by name. */
function fleet(full: string): Issue[] | undefined {
  if (!full.startsWith("fleet/")) return undefined;
  let h = 0;
  for (const c of full) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const n = h % 9;
  return Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Task ${i + 1}` }));
}

const port = Number(process.env.FAKE_GITHUB_PORT ?? 4790);

const iso = (ms: number) => new Date(ms).toISOString();
const outcome = (x: { status?: string; conclusion?: string }, parent = "completed") => {
  const status = x.status ?? parent;
  return { status, conclusion: status === "completed" ? (x.conclusion ?? "success") : null };
};
const workflowId = (name: string) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);

function actionsRun(repo: string, r: Run, at: number) {
  const workflow = r.workflow ?? "CI";
  const head = r.headRepo === undefined ? repo : r.headRepo;
  return {
    id: r.id, name: workflow, workflow_id: r.workflowId ?? workflowId(workflow), run_number: r.number ?? r.id, run_attempt: r.attempt ?? 1,
    ...outcome(r), event: "pull_request", html_url: url(repo, "actions/runs", r.id), head_branch: r.branch,
    head_repository: head === null ? null : { full_name: head },
    run_started_at: r.startedAt ?? iso(at - 60_000), updated_at: r.updatedAt ?? iso(at),
  };
}

function actionsJob(repo: string, runId: number, j: Job, index: number, at: number) {
  const o = outcome(j);
  return {
    id: runId * 100 + index, run_id: runId, name: j.name, ...o, html_url: `${url(repo, "actions/runs", runId)}/job/${runId * 100 + index}`,
    started_at: j.startedAt ?? iso(at - 60_000), completed_at: o.status === "completed" ? (j.completedAt ?? iso(at)) : null,
    // GitHub's step numbers have gaps.
    steps: (j.steps ?? []).map((s, n) => {
      const step = typeof s === "string" ? { name: s } : s;
      return { name: step.name, ...outcome(step, o.status), number: n * 2 + 1 };
    }),
  };
}

function read(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c: Buffer) => { body += c.toString(); });
    req.on("end", () => resolve(body));
  });
}

createServer(async (req, res) => {
  const body = await read(req);
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "x-ratelimit-remaining": "4999", "x-ratelimit-limit": "5000" });
    res.end(JSON.stringify(data));
  };
  if (req.method === "POST" && req.url === "/__issues") {
    const { repo, issues } = JSON.parse(body) as { repo: string; issues: Issue[] };
    repos.set(repo, issues);
    return json(200, { ok: true });
  }
  if (req.method === "POST" && req.url === "/__mode") {
    const { repo, mode } = JSON.parse(body) as { repo: string; mode: Mode };
    modes.set(repo, mode);
    return json(200, { ok: true });
  }
  if (req.method === "POST" && req.url === "/__repo") {
    const r = JSON.parse(body) as { repo: string; reset?: boolean; issues?: Issue[]; prs?: Pr[]; closedPrs?: Pr[] };
    const pick = <T>(list: [string, T][], v: T | undefined, map: Map<string, T>) => {
      const value = r.reset ? structuredClone(list.find(([k]) => k === r.repo)?.[1]) : v;
      if (value === undefined) map.delete(r.repo);
      else map.set(r.repo, value);
    };
    pick(seed.repos, r.issues, repos);
    pick(seed.prs, r.prs, prs);
    pick(seed.closedPrs, r.closedPrs, closedPrs);
    if (r.reset) runs.delete(r.repo);
    return json(200, { ok: true });
  }
  if (req.method === "POST" && req.url === "/__runs") {
    const r = JSON.parse(body) as { repo: string; runs?: Run[]; denied?: boolean };
    runs.set(r.repo, { at: Date.now(), denied: !!r.denied, runs: r.runs ?? [] });
    return json(200, { ok: true });
  }
  const actions = req.method === "GET" && /^\/repos\/([^/]+\/[^/]+)\/actions\/runs(?:\/(\d+)\/jobs)?(?:\?|$)/.exec(req.url ?? "");
  if (actions) {
    const [, full = "", runId] = actions;
    if (!req.headers.authorization) return json(401, { message: "Bad credentials" });
    const mode = modes.get(full) ?? "ok";
    if (mode === "network") { req.socket.destroy(); return; }
    if (mode === "rate") {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "3" });
      return res.end(JSON.stringify({ message: "API rate limit exceeded" }));
    }
    const token = req.headers.authorization.replace(/^(bearer|token) /i, "");
    const want = tokens.get(full);
    if (mode === "401" || (want && token !== want)) return json(401, { message: "Bad credentials" });
    if (mode === "404") return json(404, { message: "Not Found" });
    const set = runs.get(full);
    if (mode === "403" || set?.denied) return json(403, { message: "Resource not accessible by personal access token" });
    let data: unknown;
    if (runId === undefined) {
      const list = (set?.runs ?? []).map((r) => actionsRun(full, r, set!.at)).sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt);
      data = { total_count: list.length, workflow_runs: list };
    } else {
      const run = set?.runs.find((r) => r.id === Number(runId));
      if (!run) return json(404, { message: "Not Found" });
      const jobs = (run.jobs ?? []).map((j, i) => actionsJob(full, run.id, j, i, set!.at));
      data = { total_count: jobs.length, jobs };
    }
    const etag = `W/"${createHash("sha1").update(JSON.stringify(data)).digest("hex")}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, { etag, "x-ratelimit-remaining": "4999", "x-ratelimit-limit": "5000" });
      return res.end();
    }
    res.setHeader("etag", etag);
    return json(200, data);
  }
  if (req.method === "GET" && req.url === "/__health") return json(200, { ok: true });
  if (req.method === "GET" && req.url === "/__seen") return json(200, Object.fromEntries([...seen].map(([r, t]) => [r, [...t]])));
  if (req.method !== "POST" || req.url !== "/graphql") return json(404, { message: "Not Found" });
  if (!req.headers.authorization) return json(401, { message: "Bad credentials" });
  const { variables } = JSON.parse(body) as { variables: { owner: string; name?: string; withPrs?: boolean } };
  // The did-you-mean lookup after a not_found: the owner's repo names.
  if (variables.name === undefined) {
    const names = [...repos.keys()].filter((r) => r.startsWith(`${variables.owner}/`)).map((r) => ({ name: r.split("/")[1] }));
    return json(200, { data: { repositoryOwner: names.length ? { repositories: { nodes: names } } : null } });
  }
  const full = `${variables.owner}/${variables.name}`;
  const mode = modes.get(full) ?? "ok";
  if (mode === "network") { req.socket.destroy(); return; }
  if (mode === "401") return json(401, { message: "Bad credentials" });
  if (mode === "403") return json(403, { message: "Resource not accessible by personal access token" });
  if (mode === "rate") {
    res.writeHead(429, { "content-type": "application/json", "retry-after": "3" });
    return res.end(JSON.stringify({ message: "API rate limit exceeded" }));
  }
  if (mode === "404") return json(200, { data: { repository: null }, errors: [{ type: "NOT_FOUND", message: `Could not resolve to a Repository with the name '${full}'.` }] });
  const token = req.headers.authorization.replace(/^(bearer|token) /i, "");
  seen.set(full, (seen.get(full) ?? new Set()).add(token));
  const want = tokens.get(full);
  if (want && token !== want) return json(401, { message: "Bad credentials" });
  const issues = repos.get(full) ?? fleet(full);
  if (!issues) return json(200, { data: { repository: null }, errors: [{ type: "NOT_FOUND", message: `Could not resolve to a Repository with the name '${full}'.` }] });
  return json(200, {
    data: {
      rateLimit: { cost: 1, remaining: 4999, limit: 5000, resetAt: new Date(Date.now() + 3_600_000).toISOString() },
      repository: {
        nameWithOwner: full,
        issues: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: issues.map((i) => ({
            number: i.number, title: i.title, url: url(full, "issues", i.number), body: i.body ?? "",
            createdAt: T, assignees: { nodes: (i.assignees ?? []).map((login) => ({ login })) },
            blockedBy: { nodes: (i.blockedBy ?? []).map((b) => ({ ...ref(full)(b), state: b.closed ? "CLOSED" : "OPEN" })) },
            subIssues: {
              totalCount: i.kids?.length ?? 0,
              nodes: (i.kids ?? []).map((k) => ({
                ...ref(full)(k), title: k.title, url: url(k.repo ?? full, "issues", k.number),
                state: k.closed ? "CLOSED" : "OPEN", createdAt: T, closedAt: k.closed ? "2026-11-21T10:00:00Z" : null,
              })),
            },
          })),
        },
        ...(variables.withPrs ? {
          pullRequests: { nodes: (prs.get(full) ?? []).map((p) => ({ number: p.number, title: p.title, url: url(full, "pull", p.number), isDraft: !!p.draft, createdAt: T, headRefName: p.headRefName ?? `pr-${p.number}`, headRepository: p.headRepo === null ? null : { nameWithOwner: p.headRepo ?? full }, closingIssuesReferences: refs(full, p.closes) })) },
          closedPullRequests: { nodes: (closedPrs.get(full) ?? []).map((p) => ({ number: p.number, title: p.title, url: url(full, "pull", p.number), merged: !!p.merged, mergedAt: p.merged ? T : null, closedAt: T, closingIssuesReferences: refs(full, p.closes) })) },
        } : {}),
      },
    },
  });
}).listen(port, "127.0.0.1", () => console.log(`Fake GitHub on http://127.0.0.1:${port}`));
