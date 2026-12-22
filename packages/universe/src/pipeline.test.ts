import { describe, expect, it } from "vitest";
import { FAILURE_STAYS_MS, SIMULATION_MS, demoPipelines, flowOf, freshFailure, holeOf, insightOf, pipelinesByPr, simulatedPipeline, visibleStages } from "./pipeline.ts";
import type { Pipeline, Stage, StageState } from "./pipeline.ts";
import { makeDemoUniverse } from "./demo.ts";

const NOW = 1_700_000_000_000;
const SEC = 1000;

const stage = (name: string, state: StageState, o: Partial<Stage> = {}): Stage => ({
  name, state, startedAt: 0, endedAt: 0, url: "", step: null, ...o,
});
const pipe = (o: Partial<Pipeline> = {}): Pipeline => ({
  key: "a/b@1", repo: "a/b", pr: "a/b!1", name: "CI", branch: "x", url: "u", title: "t", prUrl: "p", state: "running",
  startedAt: NOW - 60 * SEC, endedAt: 0, usualMs: 100 * SEC, stages: [], ...o,
});

describe("holeOf", () => {
  const failed = (ago: number) => pipe({ state: "failed", endedAt: NOW - ago });
  it("is running while a pipeline runs or waits", () => {
    expect(holeOf([pipe()], NOW)).toBe("running");
    expect(holeOf([pipe({ state: "passed" }), pipe({ state: "waiting" })], NOW)).toBe("running");
  });
  it("is nothing once all went fine", () => {
    expect(holeOf([pipe({ state: "passed" }), pipe({ state: "skipped" })], NOW)).toBeNull();
    expect(holeOf([], NOW)).toBeNull();
  });
  it("stays failed for half an hour, over a running one", () => {
    expect(holeOf([pipe(), failed(0)], NOW)).toBe("failed");
    expect(holeOf([failed(FAILURE_STAYS_MS - 1)], NOW)).toBe("failed");
    expect(holeOf([failed(FAILURE_STAYS_MS)], NOW)).toBeNull();
    expect(holeOf([pipe(), failed(FAILURE_STAYS_MS)], NOW)).toBe("running");
    expect(FAILURE_STAYS_MS).toBe(30 * 60 * SEC);
  });
  it("only counts failures as fresh", () => {
    expect(freshFailure(failed(1), NOW)).toBe(true);
    expect(freshFailure(pipe({ state: "passed", endedAt: NOW }), NOW)).toBe(false);
  });
});

describe("pipelinesByPr", () => {
  it("groups by pull request, sorted by workflow name", () => {
    const m = pipelinesByPr([pipe({ name: "b" }), pipe({ name: "a" }), pipe({ pr: "a/b!2" })]);
    expect(m.get("a/b!1")?.map((p) => p.name)).toEqual(["a", "b"]);
    expect(m.get("a/b!2")).toHaveLength(1);
  });
});

describe("insightOf", () => {
  it("counts a running pipeline live, with the time left and the running stage", () => {
    const i = insightOf(pipe({ stages: [stage("a", "passed", { startedAt: NOW - 60 * SEC, endedAt: NOW - 40 * SEC }), stage("b", "running", { startedAt: NOW - 40 * SEC }), stage("c", "waiting")] }), NOW);
    expect(i.status).toBe("running");
    expect(i.elapsedMs).toBe(60 * SEC);
    expect(i.leftMs).toBe(40 * SEC);
    expect(i.deltaMs).toBeNull();
    expect(i.current?.name).toBe("b");
    expect(i.stages.map((s) => s.elapsedMs)).toEqual([20 * SEC, 40 * SEC, null]);
  });
  it("is slow past 1.5 times the usual time, not at it", () => {
    expect(insightOf(pipe({ startedAt: NOW - 150 * SEC }), NOW).status).toBe("running");
    expect(insightOf(pipe({ startedAt: NOW - 151 * SEC }), NOW).status).toBe("slow");
    expect(insightOf(pipe({ startedAt: NOW - 151 * SEC, usualMs: 0 }), NOW).status).toBe("running");
  });
  it("has no time left when unknown, past or not running", () => {
    expect(insightOf(pipe({ usualMs: 0 }), NOW).leftMs).toBeNull();
    expect(insightOf(pipe({ startedAt: NOW - 120 * SEC }), NOW).leftMs).toBeNull();
    expect(insightOf(pipe({ state: "waiting" }), NOW).leftMs).toBeNull();
  });
  it("never counts below zero", () => {
    const i = insightOf(pipe({ startedAt: NOW + 5 * SEC, stages: [stage("a", "running", { startedAt: NOW + 5 * SEC })] }), NOW);
    expect(i.elapsedMs).toBe(0);
    expect(i.stages[0]?.elapsedMs).toBe(0);
  });
  it("has no elapsed time before it starts", () => {
    expect(insightOf(pipe({ state: "waiting", startedAt: 0 }), NOW).elapsedMs).toBe(0);
  });
  it("compares a passed run with the usual time", () => {
    const p = pipe({ state: "passed", startedAt: NOW - 500 * SEC, endedAt: NOW - 420 * SEC });
    expect(insightOf(p, NOW).elapsedMs).toBe(80 * SEC);
    expect(insightOf(p, NOW).deltaMs).toBe(-20 * SEC);
    expect(insightOf({ ...p, usualMs: 0 }, NOW).deltaMs).toBeNull();
    expect(insightOf(p, NOW).current).toBeNull();
  });
  it("names the failed stage over a running one", () => {
    const i = insightOf(pipe({ state: "failed", endedAt: NOW, stages: [stage("a", "running"), stage("b", "failed")] }), NOW);
    expect(i.status).toBe("failed");
    expect(i.current?.name).toBe("b");
  });
});

describe("flowOf", () => {
  const states = (draft: boolean, list: StageState[]) => flowOf(draft, list.map((state) => pipe({ state }))).map((s) => `${s.id}:${s.state}`);
  it("is at draft for a draft, with review to do", () => {
    expect(states(true, [])).toEqual(["draft:now", "review:todo", "checks:todo", "merged:todo"]);
  });
  it("is at review for a ready pull request, and checks follow the pipelines", () => {
    expect(states(false, ["running"])).toEqual(["draft:done", "review:now", "checks:now", "merged:todo"]);
    expect(states(false, ["waiting", "passed"])[2]).toBe("checks:now");
    expect(states(false, ["running", "failed"])[2]).toBe("checks:failed");
    expect(states(false, ["passed", "skipped"])[2]).toBe("checks:done");
  });
});

describe("visibleStages", () => {
  const rows = (s: StageState[]) => s.map((state, n) => ({ name: String(n), state }));
  it("shows everything that fits", () => {
    expect(visibleStages(rows(["passed", "running"]), 8)).toEqual({ shown: rows(["passed", "running"]), hidden: 0 });
  });
  it("caps the list, keeping running and failed stages, in order", () => {
    const r = visibleStages(rows(["passed", "passed", "passed", "passed", "failed", "running"]), 3);
    expect(r.shown.map((s) => s.name)).toEqual(["0", "4", "5"]);
    expect(r.hidden).toBe(3);
  });
});

describe("demoPipelines", () => {
  const u = makeDemoUniverse(NOW);
  const at = (t: number) => pipelinesByPr(demoPipelines(u, t));

  it("is deterministic and only about open pull requests", () => {
    expect(demoPipelines(u, NOW)).toEqual(demoPipelines(u, NOW));
    expect(new Set(demoPipelines(u, NOW).map((p) => p.pr))).toEqual(new Set(Object.keys(u.prs)));
  });
  it("always has one failed and one passed, with times in the past", () => {
    for (let t = NOW; t < NOW + 400 * SEC; t += 7 * SEC) {
      expect(at(t).get("acme/api!45")?.[0]?.state).toBe("failed");
      expect(at(t).get("acme/api!46")?.[0]?.state).toBe("passed");
      for (const p of demoPipelines(u, t)) {
        expect(p.startedAt).toBeLessThanOrEqual(t);
        expect(p.endedAt).toBeLessThanOrEqual(t);
        for (const s of p.stages) { expect(s.startedAt).toBeLessThanOrEqual(t); expect(s.endedAt).toBeLessThanOrEqual(t); }
      }
    }
  });
  it("advances the running pipeline through its stages, some in parallel", () => {
    const seen = new Set<string>();
    let parallel = false;
    for (let t = NOW; t < NOW + 200 * SEC; t += SEC) {
      const p = at(t).get("acme/web!60")?.[0];
      const running = p?.stages.filter((s) => s.state === "running") ?? [];
      for (const s of running) { seen.add(s.name); expect(s.step).not.toBeNull(); }
      parallel ||= running.length > 1;
    }
    expect([...seen]).toEqual(expect.arrayContaining(["changes", "lint", "unit tests", "build", "gate"]));
    expect(parallel).toBe(true);
  });
});

describe("simulatedPipeline", () => {
  const pr = Object.values(makeDemoUniverse(NOW).prs)[0]!;
  const at = (ms: number, fails: boolean) => simulatedPipeline(pr, { startedAt: NOW, fails }, "Simulated CI", NOW + ms);
  it("starts at its first stage and passes before it leaves the screen", () => {
    expect(at(0, false)).toMatchObject({ state: "running", startedAt: NOW, name: "Simulated CI", pr: pr.key });
    expect(at(0, false).stages.map((s) => s.state)).toEqual(["running", "waiting", "waiting", "waiting", "waiting"]);
    expect(at(SIMULATION_MS - 1, false).state).toBe("passed");
  });
  it("gives no hint of the failure until it happens", () => {
    expect(at(5 * SEC, true).stages.map((s) => s.state)).toEqual(["passed", "running", "running", "waiting", "waiting"]);
    const end = at(SIMULATION_MS - 1, true);
    expect(end.state).toBe("failed");
    expect(end.stages.map((s) => s.state)).toEqual(["passed", "passed", "failed", "skipped", "skipped"]);
  });
  it("links only to the pull request's own checks page", () => {
    const p = at(SIMULATION_MS - 1, false);
    expect(new Set([p.url, ...p.stages.map((s) => s.url)])).toEqual(new Set([`${pr.url}/checks`]));
  });
});
