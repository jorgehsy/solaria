import type { Pipeline } from "@solaria/contract";
import { freshFailure, prKey } from "@solaria/universe";
import type { RateInfo } from "../github/client.ts";
import type { ActionsJob, ActionsResult, ActionsRun, Previous } from "../github/actions.ts";
import { buildPipelines, latestSuccess, selectRuns } from "../snapshot/pipelines.ts";
import type { OpenPrs } from "../snapshot/pipelines.ts";
import type { OpenRepoPrs, PollerEvent } from "./poller.ts";

const RUNNING_MS = 5_000;
const IDLE_MS = 10_000;
const LOW_RATE_MS = 60_000;
/** How long a repo that refused Actions is left alone. */
const REFUSED_MS = 5 * 60_000;

export interface PipelineReaderOptions {
  /** The Poller: where the open pull requests come from. */
  source: { openPullRequests(): OpenRepoPrs[]; subscribe(fn: (e: PollerEvent) => void): () => void };
  fetchRuns: (repo: string, token: string, previous?: Previous<ActionsRun[]>) => Promise<ActionsResult<ActionsRun[]>>;
  fetchJobs: (repo: string, runId: number, token: string, previous?: Previous<ActionsJob[]>) => Promise<ActionsResult<ActionsJob[]>>;
  now?: () => number;
  log?: (line: string) => void;
  /** Multiplies every regular interval; the end-to-end tests shorten them with it. */
  scale?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

interface Jobs extends Previous<ActionsJob[]> {
  /** Read after the run had finished: it will not change. */
  final: boolean;
}

/**
 * Reads the Pipelines of the open pull requests from GitHub Actions (ADR 0007), one request at a
 * time, and tells listeners when they changed. Runs only while a browser is connected: every 5 s
 * while a Pipeline is not finished, 10 s otherwise, 60 s when the rate budget runs low. A failed
 * read keeps what was read last. A failed Pipeline whose pull request closed stays for a while.
 */
export class PipelineReader {
  private readonly o: Required<PipelineReaderOptions>;
  private listeners = new Set<(p: Pipeline[]) => void>();
  private watchers = 0;
  private timer: unknown = null;
  private polling: Promise<void> | null = null;
  private pipelines: Pipeline[] = [];
  private lastKey = "[]";
  private prKey = "[]";
  /** The open pull requests changed during a round: read again at once. */
  private again = false;
  private pausedUntil = 0;
  private runs = new Map<string, Previous<ActionsRun[]>>();
  /** By `runId:attempt`. */
  private jobs = new Map<string, Jobs>();
  /** Repos that refused Actions or the token: when to ask again. */
  private refused = new Map<string, number>();
  private logged = new Set<string>();
  /** The last rate headers seen for each token. */
  private rates = new Map<string, RateInfo>();

  constructor(opts: PipelineReaderOptions) {
    this.o = {
      ...opts,
      now: opts.now ?? Date.now,
      log: opts.log ?? ((l) => console.log(l)),
      scale: opts.scale ?? 1,
      setTimer: opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
    };
    this.o.source.subscribe(() => this.sourceChanged());
  }

  current(): Pipeline[] {
    return this.pipelines;
  }

  subscribe(fn: (p: Pipeline[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A browser connected; the first one starts the reading. Returns the disconnect function. */
  addWatcher(): () => void {
    this.watchers++;
    if (this.watchers === 1 && !this.polling) this.schedule(0);
    let gone = false;
    return () => {
      if (gone) return;
      gone = true;
      if (--this.watchers === 0) this.cancel();
    };
  }

  /** One round over every repo with open pull requests. Never overlaps with itself. */
  pollOnce(): Promise<void> {
    this.polling ??= this.round()
      .catch((e: unknown) => this.o.log(`Reading pipelines failed: ${(e as Error).message}`))
      .finally(() => { this.polling = null; });
    return this.polling;
  }

  private sourceChanged() {
    const key = keyOf(this.open());
    if (key === this.prKey) return;
    this.prKey = key;
    if (this.polling) this.again = true;
    else if (this.watchers > 0) this.schedule(0);
  }

  private open(): OpenRepoPrs[] {
    return this.o.source.openPullRequests().filter((r) => r.prs.length > 0);
  }

  private nextDelay(): number {
    const now = this.o.now();
    if (this.pausedUntil > now) return this.pausedUntil - now;
    if (this.again) return 0;
    const running = this.pipelines.some((p) => p.state === "running" || p.state === "waiting");
    const low = [...this.rates.values()].some((r) => r.limit > 0 && r.remaining < r.limit * 0.2);
    return (low ? LOW_RATE_MS : running ? RUNNING_MS : IDLE_MS) * this.o.scale;
  }

  private cancel() {
    if (this.timer !== null) this.o.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(ms: number) {
    this.cancel();
    this.timer = this.o.setTimer(() => {
      this.timer = null;
      void this.pollOnce().then(() => {
        if (this.watchers > 0) this.schedule(this.nextDelay());
      });
    }, Math.max(ms, this.pausedUntil - this.o.now()));
  }

  private async round(): Promise<void> {
    if (this.o.now() < this.pausedUntil) return;
    this.again = false;
    const open = this.open();
    this.prKey = keyOf(open);
    for (const r of open) {
      await this.read(r);
      if (this.o.now() < this.pausedUntil) break;
    }
    this.publish(this.open());
  }

  private async read({ repo, token, prs }: OpenRepoPrs): Promise<void> {
    if (this.o.now() < (this.refused.get(repo) ?? 0)) return;
    const res = await this.o.fetchRuns(repo, token, this.runs.get(repo));
    this.note(token, res);
    if (!res.ok) {
      if (res.kind === "no_permission") {
        this.runs.delete(repo);
        this.refuse(repo, `${repo}: can't read GitHub Actions, so no black holes for it. Add the "Actions read" permission to its token.`);
      } else if (res.kind === "bad_token") this.refuse(repo, `${repo}: GitHub rejected the token while reading Actions.`);
      return;
    }
    this.refused.delete(repo);
    this.runs.set(repo, { data: res.data, etag: res.etag });
    for (const run of wanted([{ repo, prs }], repo, res.data)) {
      const key = `${run.id}:${run.run_attempt}`;
      const cached = this.jobs.get(key);
      if (cached?.final) continue;
      const jobs = await this.o.fetchJobs(repo, run.id, token, cached);
      this.note(token, jobs);
      if (jobs.ok) this.jobs.set(key, { data: jobs.data, etag: jobs.etag, final: run.status === "completed" });
      if (this.o.now() < this.pausedUntil) return;
    }
  }

  private refuse(repo: string, line: string) {
    this.refused.set(repo, this.o.now() + REFUSED_MS * this.o.scale);
    if (!this.logged.has(repo)) this.o.log(line);
    this.logged.add(repo);
  }

  /** Keep the token's budget, and pause at a limit: one person's tokens share one budget. */
  private note(token: string, res: ActionsResult<unknown>) {
    if (res.rate) {
      this.rates.set(token, res.rate);
      if (res.rate.remaining === 0 && res.rate.resetAt > this.o.now()) this.pausedUntil = Math.max(this.pausedUntil, res.rate.resetAt);
    }
    if (!res.ok && res.kind === "rate_limited") this.pausedUntil = Math.max(this.pausedUntil, this.o.now() + (res.retryAfterMs ?? 60_000));
  }

  /** Drop the jobs no longer needed, rebuild, keep recent failures, and tell listeners if anything changed. */
  private publish(open: OpenRepoPrs[]) {
    const runs = new Map<string, ActionsRun[]>();
    const jobs = new Map<number, ActionsJob[]>();
    const kept = new Map<string, Jobs>();
    for (const r of open) {
      const data = this.runs.get(r.repo)?.data;
      if (!data) continue;
      runs.set(r.repo, data);
      for (const run of wanted(open, r.repo, data)) {
        const key = `${run.id}:${run.run_attempt}`;
        const cached = this.jobs.get(key);
        if (!cached) continue;
        kept.set(key, cached);
        jobs.set(run.id, cached.data);
      }
    }
    this.jobs = kept;
    this.pipelines = withFailures(buildPipelines({ prs: open, runs, jobs }), this.pipelines, open, this.o.now());
    const key = JSON.stringify(this.pipelines);
    if (key === this.lastKey) return;
    this.lastKey = key;
    for (const fn of this.listeners) fn(this.pipelines);
  }
}

/**
 * The built Pipelines, plus the published ones that failed recently and whose pull request is no
 * longer open (ADR 0007), ordered by repo and pull request. While it is open, only the built ones count.
 */
function withFailures(built: Pipeline[], published: readonly Pipeline[], open: readonly OpenPrs[], now: number): Pipeline[] {
  const openKeys = new Set<string>(open.flatMap((r) => r.prs.map((p) => prKey(r.repo, p.number))));
  const kept = published.filter((p) => !openKeys.has(p.pr) && freshFailure(p, now));
  const number = (p: Pipeline) => Number(p.pr.slice(p.pr.lastIndexOf("!") + 1));
  // A stable sort: the Pipelines of one pull request keep the order they were built in.
  return [...built, ...kept].sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : number(a) - number(b)));
}

/** What identifies the set of open pull requests: a change here is worth reading at once. */
function keyOf(open: readonly OpenPrs[]): string {
  return JSON.stringify(open.map((r) => [r.repo, r.prs.map((p) => [p.number, p.headRefName, p.headRepository?.nameWithOwner])]));
}

/** The runs whose jobs a repo's Pipelines need: the selected ones, then the references of those unfinished. */
function wanted(open: readonly OpenPrs[], repo: string, data: ActionsRun[]): ActionsRun[] {
  const selected = selectRuns(open.filter((r) => r.repo === repo), new Map([[repo, data]])).map((s) => s.run);
  const references = selected.filter((r) => r.status !== "completed").map((r) => latestSuccess(data, r.workflow_id));
  return [...new Map([...selected, ...references.filter((r) => r !== undefined)].map((r) => [r.id, r])).values()];
}
