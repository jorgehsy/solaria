import { describe, expect, it } from "vitest";
import { Pipelines } from "@solaria/contract";
import type { ActionsJob, ActionsRun } from "../github/actions.ts";
import { buildPipelines, latestSuccess, selectRuns, stageState } from "./pipelines.ts";
import type { OpenPrs } from "./pipelines.ts";

const at = (s: number) => new Date(1_700_000_000_000 + s * 1000).toISOString();
const ms = (s: number) => Date.parse(at(s));

const open = (repo: string, ...prs: [number, string | undefined, string | null | undefined][]): OpenPrs => ({
  repo,
  prs: prs.map(([number, headRefName, head]) => ({
    number, title: "t", url: "u", isDraft: false, createdAt: at(0),
    ...(headRefName === undefined ? {} : { headRefName }),
    ...(head === undefined ? {} : { headRepository: head === null ? null : { nameWithOwner: head } }),
  })),
});
const run = (o: Partial<ActionsRun> & { id: number }): ActionsRun => ({
  name: "CI", workflow_id: 1, run_number: o.id, run_attempt: 1, status: "completed", conclusion: "success",
  html_url: `https://gh/runs/${o.id}`, head_branch: "feat", head_repository: { full_name: "Acme/Web" },
  run_started_at: at(0), updated_at: at(100), ...o,
});
const job = (name: string, status = "completed", conclusion: string | null = "success", extra: Partial<ActionsJob> = {}): ActionsJob => ({
  name, status, conclusion: status === "completed" ? conclusion : null, started_at: at(1), completed_at: status === "completed" ? at(2) : null, html_url: `j/${name}`, ...extra,
});
const build = (opts: { prs?: OpenPrs[]; runs: ActionsRun[]; jobs?: [number, ActionsJob[]][] }) =>
  buildPipelines({
    prs: opts.prs ?? [open("acme/web", [1, "feat", "acme/web"])],
    runs: new Map([["acme/web", opts.runs]]),
    jobs: new Map(opts.jobs ?? []),
  });

describe("stageState", () => {
  it.each([
    ["queued", null, "waiting"], ["waiting", null, "waiting"], ["pending", null, "waiting"], ["requested", null, "waiting"],
    ["in_progress", null, "running"], ["completed", "success", "passed"], ["completed", "neutral", "passed"], ["completed", "skipped", "skipped"],
    ["completed", "failure", "failed"], ["completed", "cancelled", "failed"], ["completed", "timed_out", "failed"],
    ["completed", "action_required", "failed"], ["completed", "startup_failure", "failed"], ["completed", "stale", "failed"],
  ])("maps %s/%s to %s", (status, conclusion, state) => expect(stageState(status, conclusion)).toBe(state));
});

describe("buildPipelines", () => {
  it("builds a Pipeline in the contract's shape for the pull request of the run's head repo and branch", () => {
    const out = build({ runs: [run({ id: 7 })], jobs: [[7, [job("lint")]]] });
    expect(Pipelines.parse({ pipelines: out }).pipelines).toEqual([{
      key: "acme/web@7", repo: "acme/web", pr: "acme/web!1", name: "CI", branch: "feat", url: "https://gh/runs/7", state: "passed",
      title: "t", prUrl: "u",
      startedAt: ms(0), endedAt: ms(100), usualMs: 100_000,
      stages: [{ name: "lint", state: "passed", startedAt: ms(1), endedAt: ms(2), url: "j/lint", step: null }],
    }]);
  });

  it("never matches an unknown head repo, another branch or another fork", () => {
    const runs = [run({ id: 7 })];
    for (const prs of [open("acme/web", [1, "feat", null]), open("acme/web", [1, "feat", undefined]), open("acme/web", [1, "other", "acme/web"]), open("acme/web", [1, "feat", "bob/web"]), open("acme/web", [1, undefined, "acme/web"])]) {
      expect(build({ prs: [prs], runs })).toEqual([]);
    }
    expect(build({ runs: [run({ id: 7, head_repository: null })] })).toEqual([]);
  });

  it("keeps only the newest run per workflow, by run number then attempt", () => {
    const out = build({
      runs: [run({ id: 1, run_number: 4 }), run({ id: 2, run_number: 5 }), run({ id: 3, run_number: 5, run_attempt: 2 }), run({ id: 4, workflow_id: 2, name: "Deploy" })],
    });
    expect(out.map((p) => [p.name, p.key])).toEqual([["CI", "acme/web@3"], ["Deploy", "acme/web@4"]]);
  });

  it("orders Pipelines by repo, pull request and workflow name whatever order GitHub answers in", () => {
    const prs = [open("acme/web", [2, "b", "acme/web"], [1, "feat", "acme/web"])];
    const runs = [run({ id: 1, workflow_id: 2, name: "Deploy" }), run({ id: 2, head_branch: "b" }), run({ id: 3 })];
    const out = build({ prs, runs });
    expect(out.map((p) => `${p.pr} ${p.name}`)).toEqual(["acme/web!1 CI", "acme/web!1 Deploy", "acme/web!2 CI"]);
    expect(build({ prs, runs: [...runs].reverse() })).toEqual(out);
  });

  it("stays running when a stage already failed, and leaves a run not started at time 0", () => {
    const [p] = build({ runs: [run({ id: 7, status: "in_progress", conclusion: null })], jobs: [[7, [job("lint", "completed", "failure"), job("test", "in_progress")]]] });
    expect(p).toMatchObject({ state: "running", endedAt: 0, startedAt: ms(0) });
    const [q] = build({ runs: [run({ id: 7, status: "queued", conclusion: null })], jobs: [[7, [job("lint", "queued")]]] });
    expect(q).toMatchObject({ state: "waiting", startedAt: 0, endedAt: 0, stages: [{ state: "waiting", startedAt: 0, endedAt: 0 }] });
  });

  it("takes the median of the last 5 successful runs of the workflow, on any branch", () => {
    const past = [10, 20, 30, 40, 50, 1000].map((s, i) => run({ id: 20 - i, head_branch: "main", updated_at: at(s) }));
    const others = [run({ id: 30, head_branch: "main", conclusion: "failure", updated_at: at(9000) }), run({ id: 31, workflow_id: 2, head_branch: "main" })];
    const [p] = build({ runs: [run({ id: 40, status: "in_progress", conclusion: null }), ...past, ...others] });
    expect(p!.usualMs).toBe(30_000);
    expect(build({ runs: [run({ id: 40, status: "in_progress", conclusion: null })] })[0]!.usualMs).toBe(0);
    expect(latestSuccess([...past, ...others], 1)?.id).toBe(20);
  });

  it("appends the stages still to come from the latest successful run, in its order", () => {
    const good = run({ id: 5, head_branch: "main" });
    const running = run({ id: 7, status: "in_progress", conclusion: null });
    const [p] = build({ runs: [running, good], jobs: [[7, [job("test", "in_progress")]], [5, [job("lint"), job("test"), job("deploy")]]] });
    expect(p!.stages.map((s) => [s.name, s.state, s.url, s.startedAt])).toEqual([
      ["test", "running", "j/test", ms(1)], ["lint", "waiting", "", 0], ["deploy", "waiting", "", 0],
    ]);
    const [done] = build({ runs: [run({ id: 7, conclusion: "failure" }), good], jobs: [[7, [job("test")]], [5, [job("lint"), job("test")]]] });
    expect(done!.stages.map((s) => s.name)).toEqual(["test"]);
  });

  it("names the running or first failed step by its position, not GitHub's number", () => {
    const step = (name: string, number: number, status = "completed", conclusion: string | null = "success") => ({ name, number, status, conclusion });
    const running = { steps: [step("Set up", 1), step("Checkout", 2), step("Test", 7, "in_progress", null), step("Post", 9, "pending", null)] };
    const between = { steps: [step("Set up", 1), step("Checkout", 4), step("Test", 7, "pending", null)] };
    const failed = { steps: [step("Set up", 1), step("Skip", 2, "completed", "skipped"), step("Test", 5, "completed", "failure"), step("Post", 9, "completed", "failure")] };
    const [p] = build({
      runs: [run({ id: 7, status: "in_progress", conclusion: null })],
      jobs: [[7, [job("a", "in_progress", null, running), job("b", "in_progress", null, between), job("c", "completed", "failure", failed), job("d", "completed", "success", running), job("e", "in_progress")]]],
    });
    expect(p!.stages.map((s) => s.step)).toEqual([
      { name: "Test", number: 3, total: 4 }, { name: "Checkout", number: 2, total: 3 }, { name: "Test", number: 3, total: 4 }, null, null,
    ]);
  });

  it("uses the configured repo spelling in the keys", () => {
    const [p] = buildPipelines({ prs: [open("Acme/Web", [3, "feat", "ACME/web"])], runs: new Map([["Acme/Web", [run({ id: 7 })]]]), jobs: new Map() });
    expect(p).toMatchObject({ key: "Acme/Web@7", repo: "Acme/Web", pr: "Acme/Web!3" });
    expect(selectRuns([open("Acme/Web", [3, "feat", "ACME/web"])], new Map([["Acme/Web", [run({ id: 7 })]]]))).toHaveLength(1);
  });
});
