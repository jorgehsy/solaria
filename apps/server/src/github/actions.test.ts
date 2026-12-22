import { describe, expect, it } from "vitest";
import { fetchJobs, fetchRuns } from "./actions.ts";
import type { GetLike } from "./actions.ts";

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
function fake(...answers: (Answer | Error)[]) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const get: GetLike = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const a = answers.shift() ?? { status: 500 };
    if (a instanceof Error) throw a;
    return { status: a.status, headers: { get: (n: string) => a.headers?.[n.toLowerCase()] ?? null }, json: async () => a.body };
  };
  return { get, calls };
}
const run = { id: 7, workflow_id: 1 };
const rate = { "x-ratelimit-remaining": "4000", "x-ratelimit-limit": "5000", "x-ratelimit-reset": "100" };

describe("fetchRuns", () => {
  it("reads the pull request runs with the token and keeps the etag and rate", async () => {
    const f = fake({ status: 200, body: { workflow_runs: [run] }, headers: { etag: 'W/"a"', ...rate } });
    const r = await fetchRuns("acme/web", "tok", { fetch: f.get, apiUrl: "http://gh/" });
    expect(f.calls[0]!.url).toBe("http://gh/repos/acme/web/actions/runs?event=pull_request&per_page=50");
    expect(f.calls[0]!.headers.authorization).toBe("bearer tok");
    expect(f.calls[0]!.headers["user-agent"]).toBe("solaria");
    expect(f.calls[0]!.headers["if-none-match"]).toBeUndefined();
    expect(r).toEqual({ ok: true, data: [run], etag: 'W/"a"', rate: { remaining: 4000, limit: 5000, resetAt: 100_000, cost: 0 } });
  });

  it("sends If-None-Match and reuses the last body on 304", async () => {
    const f = fake({ status: 304 });
    const r = await fetchRuns("acme/web", "tok", { fetch: f.get, previous: { data: [run as never], etag: '"a"' } });
    expect(f.calls[0]!.headers["if-none-match"]).toBe('"a"');
    expect(r).toMatchObject({ ok: true, data: [run], etag: '"a"' });
  });

  it.each([
    ["no_permission", { status: 403, headers: { "x-ratelimit-remaining": "10", "x-ratelimit-limit": "5000" } }],
    ["no_permission", { status: 404 }],
    ["bad_token", { status: 401 }],
    ["rate_limited", { status: 429 }],
    ["rate_limited", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-limit": "5000" } }],
    ["rate_limited", { status: 403, headers: { "retry-after": "3" } }],
    ["network", { status: 502 }],
    ["network", { status: 200, body: { nope: 1 } }],
    ["network", new Error("offline")],
  ] as const)("maps a failure to %s", async (kind, answer) => {
    const f = fake(answer as Answer | Error);
    expect(await fetchRuns("acme/web", "tok", { fetch: f.get })).toMatchObject({ ok: false, kind });
  });

  it("says how long to wait at a limit", async () => {
    const f = fake({ status: 403, headers: { "retry-after": "3" } });
    expect(await fetchRuns("a/b", "t", { fetch: f.get })).toMatchObject({ retryAfterMs: 3000 });
  });
});

describe("fetchJobs", () => {
  it("reads the jobs of a run's latest attempt", async () => {
    const job = { name: "lint", status: "queued" };
    const f = fake({ status: 200, body: { jobs: [job] } });
    const r = await fetchJobs("acme/web", 7, "tok", { fetch: f.get });
    expect(f.calls[0]!.url).toBe("https://api.github.com/repos/acme/web/actions/runs/7/jobs?per_page=100");
    expect(r).toMatchObject({ ok: true, data: [job] });
  });
});
