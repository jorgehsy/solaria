import { describe, expect, it } from "vitest";
import type { Pipeline } from "@solaria/contract";
import { PipelineReader } from "./pipelines.ts";
import type { PipelineReaderOptions } from "./pipelines.ts";
import type { ActionsFailure, ActionsJob, ActionsResult, ActionsRun } from "../github/actions.ts";
import type { OpenRepoPrs } from "./poller.ts";

const at = "2026-11-20T10:00:00Z";
const run = (id: number, status = "in_progress", over: Partial<ActionsRun> = {}): ActionsRun => ({
  id, name: "CI", workflow_id: 1, run_number: id, run_attempt: 1, status, conclusion: status === "completed" ? "success" : null,
  html_url: "u", head_branch: "feat", head_repository: { full_name: "acme/web" }, run_started_at: at, updated_at: at, ...over,
});
const job = (name: string): ActionsJob => ({ name, status: "completed", conclusion: "success", started_at: at, completed_at: at, html_url: "j" });
const pr = (number: number, branch = "feat") => ({ number, title: "t", url: "u", isDraft: false, createdAt: at, headRefName: branch, headRepository: { nameWithOwner: "acme/web" } });
const web = (...prs: ReturnType<typeof pr>[]): OpenRepoPrs => ({ repo: "acme/web", token: "secret-token", prs });

const good = <T>(data: T, remaining = 4000, resetAt = 0): ActionsResult<T> => ({ ok: true, data, etag: '"e"', rate: { remaining, limit: 5000, resetAt, cost: 0 } });
const fail = (kind: ActionsFailure, extra: { retryAfterMs?: number } = {}): ActionsResult<never> => ({ ok: false, kind, message: kind, rate: null, ...extra });

function setup(opts: Partial<PipelineReaderOptions> = {}) {
  let now = 1_000_000;
  const world = {
    repos: [web(pr(1))] as OpenRepoPrs[],
    runs: good([run(7)]) as ActionsResult<ActionsRun[]>,
    jobs: new Map<number, ActionsResult<ActionsJob[]>>(),
  };
  const calls: string[] = [];
  const logs: string[] = [];
  const sent: Pipeline[][] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let ids = 0;
  let changed = () => {};
  const reader = new PipelineReader({
    source: { openPullRequests: () => world.repos, subscribe: (fn) => { changed = () => fn({ kind: "fresh", checkedAt: 0, pollMs: 0 }); return () => {}; } },
    fetchRuns: async (repo) => { calls.push(`runs ${repo}`); return world.runs; },
    fetchJobs: async (_repo, id) => { calls.push(`jobs ${id}`); return world.jobs.get(id) ?? good([job(`job-${id}`)]); },
    now: () => now,
    log: (l) => logs.push(l),
    setTimer: (fn, ms) => { timers.set(++ids, { fn, ms }); return ids; },
    clearTimer: (t) => { timers.delete(t as number); },
    ...opts,
  });
  reader.subscribe((p) => sent.push(p));
  const next = () => [...timers.values()].at(-1)?.ms;
  const round = async () => { calls.length = 0; await reader.pollOnce(); };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const fire = async () => {
    const [id, t] = [...timers].at(-1)!;
    timers.delete(id);
    t.fn();
    await settle();
  };
  return { reader, world, calls, logs, sent, timers, next, round, fire, changed: () => changed(), advance: (ms: number) => { now += ms; } };
}

describe("PipelineReader", () => {
  it("runs only while a browser watches, starting at once", async () => {
    const s = setup();
    expect(s.timers.size).toBe(0);
    const leave = s.reader.addWatcher();
    expect(s.next()).toBe(0);
    await s.fire();
    expect(s.calls).toEqual(["runs acme/web", "jobs 7"]);
    expect(s.next()).toBe(5_000);
    leave();
    leave();
    expect(s.timers.size).toBe(0);
  });

  it("asks every 5 s while a run is not completed, every 10 s otherwise", async () => {
    const s = setup();
    s.reader.addWatcher();
    await s.fire();
    expect(s.next()).toBe(5_000);
    s.world.runs = good([run(7, "completed")]);
    await s.fire();
    expect(s.next()).toBe(10_000);
  });

  it("starts again at once when the set of open pull requests changes", async () => {
    const s = setup();
    s.reader.addWatcher();
    await s.fire();
    s.changed();
    expect(s.next()).toBe(5_000);
    s.world.repos = [web(pr(1), pr(2, "other"))];
    s.changed();
    expect(s.next()).toBe(0);
  });

  it("skips repos with no open pull requests", async () => {
    const s = setup();
    s.world.repos = [web()];
    await s.round();
    expect(s.calls).toEqual([]);
    expect(s.reader.current()).toEqual([]);
  });

  it("emits only when the pipelines changed", async () => {
    const s = setup();
    await s.round();
    await s.round();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]![0]).toMatchObject({ key: "acme/web@7", state: "running" });
    s.world.repos = [web()];
    await s.round();
    expect(s.sent.at(-1)).toEqual([]);
  });

  it("refetches unfinished jobs each round, a finished run once more, and reference jobs once", async () => {
    const s = setup();
    s.world.runs = good([run(7), run(5, "completed", { head_branch: "main" })]);
    await s.round();
    expect(s.calls).toEqual(["runs acme/web", "jobs 7", "jobs 5"]);
    await s.round();
    expect(s.calls).toEqual(["runs acme/web", "jobs 7"]);
    s.world.runs = good([run(7, "completed"), run(5, "completed", { head_branch: "main" })]);
    await s.round();
    expect(s.calls).toEqual(["runs acme/web", "jobs 7"]);
    await s.round();
    expect(s.calls).toEqual(["runs acme/web"]);
    // A new attempt is another cache entry.
    s.world.runs = good([run(7, "completed", { run_attempt: 2 })]);
    await s.round();
    expect(s.calls).toEqual(["runs acme/web", "jobs 7"]);
  });

  it("drops cached jobs that are no longer needed", async () => {
    const s = setup();
    s.world.runs = good([run(7, "completed")]);
    await s.round();
    s.world.repos = [web()];
    await s.round();
    s.world.repos = [web(pr(1))];
    await s.round();
    expect(s.calls).toEqual(["runs acme/web", "jobs 7"]);
  });

  it("logs a missing Actions permission once, without the token, and retries that repo every 5 min", async () => {
    const s = setup();
    s.world.runs = fail("no_permission");
    await s.round();
    await s.round();
    expect(s.calls).toEqual([]);
    expect(s.logs).toHaveLength(1);
    expect(s.logs[0]).toContain("acme/web");
    expect(s.logs[0]).toContain("Actions read");
    expect(s.logs[0]).toContain("so no black holes for it");
    expect(s.logs[0]).not.toContain("secret-token");
    s.advance(5 * 60_000);
    await s.round();
    expect(s.calls).toEqual(["runs acme/web"]);
    expect(s.logs).toHaveLength(1);
  });

  it("slows to 60 s below 20% of the rate budget", async () => {
    const s = setup();
    s.world.runs = good([run(7)], 900);
    s.world.jobs.set(7, good([], 900));
    s.reader.addWatcher();
    await s.fire();
    expect(s.next()).toBe(60_000);
  });

  it("pauses at a rate limit until retry-after, keeping the last pipelines", async () => {
    const s = setup();
    s.reader.addWatcher();
    await s.fire();
    s.world.runs = fail("rate_limited", { retryAfterMs: 90_000 });
    await s.fire();
    expect(s.next()).toBe(90_000);
    expect(s.reader.current()).toHaveLength(1);
    await s.round();
    expect(s.calls).toEqual([]);
    s.changed();
    s.world.repos = [web(pr(1), pr(2))];
    s.changed();
    expect(s.next()).toBe(90_000);
  });

  it("pauses until reset when nothing is left", async () => {
    const s = setup();
    s.world.runs = good([run(7)], 0, 1_000_000 + 120_000);
    s.reader.addWatcher();
    await s.fire();
    expect(s.next()).toBe(120_000);
  });

  it("keeps the last pipelines on a network failure", async () => {
    const s = setup();
    await s.round();
    s.world.runs = fail("network");
    await s.round();
    expect(s.reader.current()).toHaveLength(1);
    expect(s.sent).toHaveLength(1);
  });

  it("never overlaps rounds", async () => {
    const s = setup();
    await Promise.all([s.reader.pollOnce(), s.reader.pollOnce()]);
    expect(s.calls).toEqual(["runs acme/web", "jobs 7"]);
  });

  it("shortens every interval by the test scale", async () => {
    const s = setup({ scale: 1 / 60 });
    s.reader.addWatcher();
    await s.fire();
    expect(s.next()).toBeCloseTo(5_000 / 60);
  });
});

describe("PipelineReader: a failed Pipeline after its pull request closes", () => {
  const failed = (id: number, over: Partial<ActionsRun> = {}) => run(id, "completed", { conclusion: "failure", ...over });
  /** A reader whose clock is `after` ms past the end of the run, having published once. */
  async function published(first: ActionsRun, after = 60_000) {
    const s = setup();
    s.advance(Date.parse(at) + after - 1_000_000);
    s.world.runs = good([first]);
    await s.round();
    return s;
  }

  it("stays, unchanged and without GitHub requests, until 30 minutes after it ended", async () => {
    const s = await published(failed(7));
    const before = s.reader.current();
    s.world.repos = [web()];
    await s.round();
    expect(s.calls).toEqual([]);
    expect(s.reader.current()).toEqual(before);
    expect(s.sent).toHaveLength(1);
    s.advance(29 * 60_000 - 1);
    await s.round();
    expect(s.reader.current()).toEqual(before);
    s.advance(1);
    await s.round();
    expect(s.calls).toEqual([]);
    expect(s.reader.current()).toEqual([]);
    expect(s.sent.at(-1)).toEqual([]);
    expect(s.sent).toHaveLength(2);
  });

  it("expires on the regular timer when no pull request is left open", async () => {
    const s = await published(failed(7));
    s.world.repos = [web()];
    s.reader.addWatcher();
    await s.fire();
    expect(s.next()).toBe(10_000);
    s.advance(30 * 60_000);
    await s.fire();
    expect(s.sent.at(-1)).toEqual([]);
    expect(s.next()).toBe(10_000);
  });

  it.each([["running", run(7)], ["passed", run(7, "completed")]])("drops a %s one at once", async (_name, first) => {
    const s = await published(first);
    s.world.repos = [web()];
    await s.round();
    expect(s.reader.current()).toEqual([]);
  });

  it("does not duplicate it when the pull request reopens", async () => {
    const s = await published(failed(7));
    s.world.repos = [web()];
    await s.round();
    s.world.repos = [web(pr(1))];
    await s.round();
    expect(s.reader.current().map((p) => p.key)).toEqual(["acme/web@7"]);
  });

  it("is replaced by a newer run of the workflow while the pull request is open", async () => {
    const s = await published(failed(7));
    s.world.runs = good([run(8), failed(7)]);
    await s.round();
    expect(s.reader.current().map((p) => p.key)).toEqual(["acme/web@8"]);
  });

  it("keeps the order by pull request among the open ones", async () => {
    const s = setup();
    s.advance(Date.parse(at) - 1_000_000);
    s.world.repos = [web(pr(1), pr(2, "other"))];
    s.world.runs = good([failed(7), run(8, "in_progress", { head_branch: "other" }), failed(9, { workflow_id: 2, name: "Deploy" })]);
    await s.round();
    const order = s.reader.current().map((p) => p.key);
    expect(order).toEqual(["acme/web@7", "acme/web@9", "acme/web@8"]);
    s.world.repos = [web(pr(2, "other"))];
    await s.round();
    await s.round();
    expect(s.reader.current().map((p) => p.key)).toEqual(order);
    expect(s.sent).toHaveLength(1);
  });
});
