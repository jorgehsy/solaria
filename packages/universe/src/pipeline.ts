import type { PrKey, PullRequest, Universe } from "./model.ts";

/** Same shapes as `@solaria/contract`'s `Stage` and `Pipeline` (ADR 0007). Times are epoch ms; 0 means not yet. */
export type StageState = "waiting" | "running" | "passed" | "failed" | "skipped";

export interface Stage {
  name: string;
  state: StageState;
  startedAt: number;
  endedAt: number;
  url: string;
  step: { name: string; number: number; total: number } | null;
}

export interface Pipeline {
  key: string;
  repo: string;
  pr: PrKey;
  name: string;
  branch: string;
  url: string;
  /** The pull request's own title and page: a failed Pipeline outlives it on screen. */
  title: string;
  prUrl: string;
  state: StageState;
  startedAt: number;
  endedAt: number;
  usualMs: number;
  stages: Stage[];
}

/** How long a failed Pipeline stays on screen, counted from its end. */
export const FAILURE_STAYS_MS = 30 * 60_000;

/** Whether a failed Pipeline is still recent enough to show. */
export function freshFailure(p: Pick<Pipeline, "state" | "endedAt">, now: number): boolean {
  return p.state === "failed" && now - p.endedAt < FAILURE_STAYS_MS;
}

/** What a pull request's black hole shows: "failed" wins over "running"; null means no black hole. */
export function holeOf(pipelines: readonly Pipeline[], now: number): "running" | "failed" | null {
  if (pipelines.some((p) => freshFailure(p, now))) return "failed";
  return pipelines.some((p) => p.state === "running" || p.state === "waiting") ? "running" : null;
}

/** Pipelines by pull request, each list in a stable order (by workflow name). */
export function pipelinesByPr(pipelines: readonly Pipeline[]): Map<PrKey, Pipeline[]> {
  const out = new Map<PrKey, Pipeline[]>();
  for (const p of pipelines) out.set(p.pr, [...(out.get(p.pr) ?? []), p]);
  for (const l of out.values()) l.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export type PipelineStatus = StageState | "slow";

export interface StageInsight extends Stage {
  /** Live while running; null when it has not started. */
  elapsedMs: number | null;
}

/** What the hover card says about one Pipeline, as data. */
export interface Insight {
  status: PipelineStatus;
  elapsedMs: number;
  /** Time left at the usual pace; null when unknown, not running or already past. */
  leftMs: number | null;
  /** For a passed run: how much slower (positive) or faster than usual; null when unknown. */
  deltaMs: number | null;
  /** The failed stage, or else the running one. */
  current: StageInsight | null;
  stages: StageInsight[];
}

/** A run is slow past this many times the usual duration. */
const SLOW = 1.5;

/** Time from start to end, or to `now` while still going; null when it has not started. */
function spent(x: { state: StageState; startedAt: number; endedAt: number }, now: number): number | null {
  if (!x.startedAt) return null;
  const end = x.state === "running" || x.state === "waiting" ? now : x.endedAt;
  return end ? Math.max(0, end - x.startedAt) : null;
}

export function insightOf(p: Pipeline, now: number): Insight {
  const elapsed = spent(p, now);
  const elapsedMs = elapsed ?? 0;
  const running = p.state === "running";
  const status: PipelineStatus = running && p.usualMs > 0 && elapsedMs > SLOW * p.usualMs ? "slow" : p.state;
  const left = p.usualMs - elapsedMs;
  const stages = p.stages.map((s) => ({ ...s, elapsedMs: s.state === "waiting" || s.state === "skipped" ? null : spent(s, now) }));
  const current =
    p.state === "failed" || running ? (stages.find((s) => s.state === "failed") ?? stages.find((s) => s.state === "running") ?? null) : null;
  return {
    status,
    elapsedMs,
    leftMs: running && p.usualMs > 0 && left > 0 ? left : null,
    deltaMs: p.state === "passed" && p.usualMs > 0 && elapsed !== null ? elapsed - p.usualMs : null,
    current,
    stages,
  };
}

/** At most `max` stages, in order; running and failed ones are never hidden. */
export function visibleStages<T extends { state: StageState }>(stages: readonly T[], max: number): { shown: T[]; hidden: number } {
  const must = (s: T) => s.state === "running" || s.state === "failed";
  let room = Math.max(0, max - stages.filter(must).length);
  const shown = stages.filter((s) => must(s) || room-- > 0);
  return { shown, hidden: stages.length - shown.length };
}

export type FlowStep = "draft" | "review" | "checks" | "merged";
export type FlowState = "done" | "now" | "todo" | "failed";

/** Where an open pull request is on its way to being merged. */
export function flowOf(draft: boolean, pipelines: readonly Pipeline[]): { id: FlowStep; state: FlowState }[] {
  const has = (...s: StageState[]) => pipelines.some((p) => s.includes(p.state));
  const checks: FlowState = has("failed") ? "failed" : has("running", "waiting") ? "now" : pipelines.length ? "done" : "todo";
  return [
    { id: "draft", state: draft ? "now" : "done" },
    { id: "review", state: draft ? "todo" : "now" },
    { id: "checks", state: checks },
    { id: "merged", state: "todo" },
  ];
}

/* ----- demo ----- */

const DEMO_STEPS = ["Set up job", "Check out", "Install dependencies", "Run", "Upload results", "Complete job"];
const BUILD_FROM = 68;
/** The demo workflow: seconds after the run starts at which each stage starts and ends. */
const DEMO_STAGES = [
  { name: "changes", from: 0, to: 8 },
  { name: "lint", from: 8, to: 33 },
  { name: "unit tests", from: 8, to: 68 },
  { name: "build", from: BUILD_FROM, to: 118 },
  { name: "gate", from: 118, to: 124 },
];
const DEMO_RUN = 124;
/** A running demo pipeline rests this long on "passed" before it starts over. */
const DEMO_REST = 20;
/** The demo's own pull requests each show one thing; others (demo events) run in a loop. */
const DEMO_FATE: Record<PrKey, "passed" | "failed"> = { "acme/api!45": "failed", "acme/api!46": "passed" };

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function demoPipeline(pr: PullRequest, now: number): Pipeline {
  const fate = DEMO_FATE[pr.key];
  const h = hash(pr.key);
  const cycle = (DEMO_RUN + DEMO_REST) * 1000;
  const offset = h % cycle;
  const phase = (now + offset) % cycle;
  // A finished demo run is the previous loop's, so its times are always in the past.
  const startedAt = now - phase - (fate ? cycle : 0);
  const runId = 1_000_000 + (h % 9_000_000);
  return madeUpRun(pr, { startedAt, fails: fate === "failed", second: 1000, runId }, now);
}

function madeUpRun(pr: PullRequest, o: { startedAt: number; fails: boolean; /** Length of a demo second, in ms. */ second: number; runId: number }, now: number): Pipeline {
  const { startedAt, fails, runId } = o;
  const at = (sec: number) => startedAt + sec * o.second;
  const url = `https://github.com/${pr.repo}/actions/runs/${runId}`;
  /** In the failed run, unit tests break partway and the stages after them never run. */
  const failedAt = 40;
  const stages = DEMO_STAGES.map((d, n): Stage => {
    const breaks = fails && d.name === "unit tests";
    const to = breaks ? failedAt : d.to;
    const skipped = fails && d.from >= BUILD_FROM && now >= at(failedAt);
    const state: StageState = skipped ? "skipped" : now < at(d.from) ? "waiting" : now < at(to) ? "running" : breaks ? "failed" : "passed";
    const stepAt = (share: number) => {
      const number = Math.min(DEMO_STEPS.length, 1 + Math.floor(share * DEMO_STEPS.length));
      return { name: DEMO_STEPS[number - 1] ?? "", number, total: DEMO_STEPS.length };
    };
    const step = state === "running" ? stepAt((now - at(d.from)) / (at(to) - at(d.from))) : state === "failed" ? stepAt(0.5) : null;
    const started = state === "running" || state === "passed" || state === "failed";
    return {
      name: d.name, state, step,
      startedAt: started ? at(d.from) : 0,
      endedAt: state === "passed" || state === "failed" ? at(to) : 0,
      url: started ? `${url}/job/${runId * 10 + n}` : "",
    };
  });
  const state: StageState = now < at(fails ? failedAt : DEMO_RUN) ? "running" : fails ? "failed" : "passed";
  return {
    key: `${pr.repo}@${runId}`, repo: pr.repo, pr: pr.key, name: "CI", branch: `demo/pr-${pr.number}`, url, title: pr.title, prUrl: pr.url, state,
    startedAt,
    endedAt: state === "failed" ? at(failedAt) : state === "passed" ? at(DEMO_RUN) : 0,
    usualMs: DEMO_RUN * o.second,
    stages,
  };
}

/** Made-up pipelines for the demo Universe's open pull requests: the same for the same PR and moment. */
export function demoPipelines(u: Universe, now: number): Pipeline[] {
  return Object.values(u.prs).map((pr) => demoPipeline(pr, now));
}

/** A pipeline started from the demo panel. */
export interface Simulation {
  startedAt: number;
  fails: boolean;
}

/** Simulated runs go four times faster than the demo's own, so a whole one takes about half a minute. */
const SIM_SECOND = 250;
/** How long a simulated run stands in for the real ones, from its start: the run, then a rest on its result. */
export const SIMULATION_MS = DEMO_RUN * SIM_SECOND + DEMO_REST * 1000;

/** The simulated run at `now`. Its name says it is pretend, and its links lead to the pull request's own checks page. */
export function simulatedPipeline(pr: PullRequest, sim: Simulation, name: string, now: number): Pipeline {
  const p = madeUpRun(pr, { ...sim, second: SIM_SECOND, runId: 0 }, now);
  const url = `${pr.url}/checks`;
  return { ...p, key: `${pr.repo}@simulated-${pr.number}`, name, url, stages: p.stages.map((s) => ({ ...s, url: s.url && url })) };
}
