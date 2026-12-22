/**
 * Build the Pipelines from open pull requests and GitHub Actions replies (ADR 0007). Pure.
 * A run belongs to a pull request when its head repository and branch match; per pull request
 * and workflow only the newest run counts.
 */
import type { Pipeline, Stage, StageState } from "@solaria/contract";
import { prKey } from "@solaria/universe";
import type { ActionsJob, ActionsRun } from "../github/actions.ts";
import type { GqlPullRequest } from "../github/query.ts";

export interface OpenPrs {
  /** The configured spelling, as the snapshot builder uses it. */
  repo: string;
  prs: GqlPullRequest[];
}
export interface SelectedRun {
  repo: string;
  pr: number;
  title: string;
  prUrl: string;
  run: ActionsRun;
}
export interface PipelineInput {
  prs: readonly OpenPrs[];
  /** Runs of each repo, keyed by the same spelling as `prs`. */
  runs: ReadonlyMap<string, ActionsRun[]>;
  /** Jobs by run id, for the selected runs and for the reference runs. */
  jobs: ReadonlyMap<number, ActionsJob[]>;
}

const time = (s: string | null | undefined): number => {
  const t = Date.parse(s ?? "");
  return Number.isNaN(t) ? 0 : t;
};
const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const newestFirst = (a: ActionsRun, b: ActionsRun) => b.run_number - a.run_number || b.run_attempt - a.run_attempt;
const succeeded = (r: ActionsRun) => r.status === "completed" && r.conclusion === "success";

export function stageState(status: string, conclusion: string | null): StageState {
  if (status !== "completed") return status === "in_progress" ? "running" : "waiting";
  if (conclusion === "success" || conclusion === "neutral") return "passed";
  return conclusion === "skipped" ? "skipped" : "failed";
}

/** The newest run of each workflow for each open pull request, in a stable order. */
export function selectRuns(prs: readonly OpenPrs[], runs: ReadonlyMap<string, ActionsRun[]>): SelectedRun[] {
  const out: SelectedRun[] = [];
  for (const { repo, prs: open } of prs) {
    for (const pr of open) {
      const head = pr.headRepository?.nameWithOwner.toLowerCase();
      if (!head || !pr.headRefName) continue;
      const newest = new Map<number, ActionsRun>();
      for (const run of runs.get(repo) ?? []) {
        if (run.head_branch !== pr.headRefName || run.head_repository?.full_name.toLowerCase() !== head) continue;
        const kept = newest.get(run.workflow_id);
        if (!kept || newestFirst(run, kept) < 0) newest.set(run.workflow_id, run);
      }
      for (const run of newest.values()) out.push({ repo, pr: pr.number, title: pr.title, prUrl: pr.url, run });
    }
  }
  return out.sort((a, b) => text(a.repo, b.repo) || a.pr - b.pr || text(a.run.name ?? "", b.run.name ?? "") || a.run.workflow_id - b.run.workflow_id);
}

/** The latest successful run of a workflow, on any branch: the reference for stages still to come. */
export function latestSuccess(runs: readonly ActionsRun[], workflowId: number): ActionsRun | undefined {
  return runs.filter((r) => r.workflow_id === workflowId && succeeded(r)).sort(newestFirst)[0];
}

/** The median duration of the workflow's last 5 good runs; 0 when unknown. */
function usualMs(runs: readonly ActionsRun[], workflowId: number): number {
  const ds = runs
    .filter((r) => r.workflow_id === workflowId && succeeded(r))
    .sort(newestFirst)
    .slice(0, 5)
    .map((r) => time(r.updated_at) - time(r.run_started_at))
    .filter((d) => d > 0)
    .sort((a, b) => a - b);
  // The middle one, or the two middle ones when the count is even.
  const middle = ds.slice(Math.floor((ds.length - 1) / 2), Math.floor(ds.length / 2) + 1);
  return middle.length ? Math.round(middle.reduce((a, b) => a + b, 0) / middle.length) : 0;
}

function stepOf(job: ActionsJob, state: StageState): Stage["step"] {
  const steps = job.steps ?? [];
  let i = -1;
  if (state === "running") {
    i = steps.findIndex((s) => s.status === "in_progress");
    if (i < 0) i = steps.findLastIndex((s) => s.status === "completed");
  } else if (state === "failed") {
    i = steps.findIndex((s) => s.status === "completed" && stageState(s.status, s.conclusion) === "failed");
  }
  // GitHub's own `number` has gaps, so the position in the list counts.
  const step = steps[i];
  return step ? { name: step.name, number: i + 1, total: steps.length } : null;
}

function stage(job: ActionsJob): Stage {
  const state = stageState(job.status, job.conclusion);
  const started = state !== "waiting" && state !== "skipped";
  return {
    name: job.name, state,
    startedAt: started ? time(job.started_at) : 0,
    endedAt: started && job.status === "completed" ? time(job.completed_at) : 0,
    url: job.html_url ?? "",
    step: stepOf(job, state),
  };
}

/** The reference jobs not listed yet, as waiting stages, in the reference's order. */
function expected(listed: readonly ActionsJob[], reference: readonly ActionsJob[]): Stage[] {
  const names = listed.map((j) => j.name);
  return reference.flatMap((j): Stage[] => {
    const i = names.indexOf(j.name);
    if (i >= 0) {
      names.splice(i, 1);
      return [];
    }
    return [{ name: j.name, state: "waiting", startedAt: 0, endedAt: 0, url: "", step: null }];
  });
}

export function buildPipelines({ prs, runs, jobs }: PipelineInput): Pipeline[] {
  return selectRuns(prs, runs).map(({ repo, pr, title, prUrl, run }) => {
    const all = runs.get(repo) ?? [];
    const listed = jobs.get(run.id) ?? [];
    const state = stageState(run.status, run.conclusion);
    const done = run.status === "completed";
    const reference = done ? undefined : latestSuccess(all, run.workflow_id);
    return {
      key: `${repo}@${run.id}`, repo, pr: prKey(repo, pr), name: run.name ?? "", branch: run.head_branch ?? "", url: run.html_url, title, prUrl, state,
      startedAt: state === "waiting" ? 0 : time(run.run_started_at),
      endedAt: done ? time(run.updated_at) : 0,
      usualMs: usualMs(all, run.workflow_id),
      stages: [...listed.map(stage), ...(reference ? expected(listed, jobs.get(reference.id) ?? []) : [])],
    };
  });
}
