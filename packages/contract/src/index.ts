import { z } from "zod";

/**
 * The only error codes a repo or the whole Universe can report (spec section 6).
 * Org approval and SSO problems are `no_access` with a hint, never a new code.
 */
export const ErrorCode = z.enum(["bad_token", "no_access", "not_found", "rate_limited", "network"]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** `owner/repo`, GitHub's allowed characters only. */
export const RepoName = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "expected owner/repo");

/** `solaria.config.json`: exactly `{ "repos": [...] }`. Unknown keys are a broken config. */
export const Config = z.strictObject({
  repos: z.array(RepoName),
});
export type Config = z.infer<typeof Config>;

/** One configured repo's health. A failing repo keeps its last good data, marked `stale`. */
export const RepoStatus = z.strictObject({
  repo: RepoName,
  ok: z.boolean(),
  stale: z.boolean(),
  code: ErrorCode.optional(),
  /** Extra words for the card: the variable to add (`GITHUB_TOKEN_ACME`), or the did-you-mean repo for `not_found`. */
  hint: z.string().optional(),
  /** When this repo was last read fine (epoch ms): the age on a stale card. */
  okAt: z.number().optional(),
});
export type RepoStatus = z.infer<typeof RepoStatus>;

/** The whole Universe's health: one centred card only for a rejected token or every repo failing. */
export const UniverseStatus = z.strictObject({
  state: z.enum(["ok", "loading", "error"]),
  code: ErrorCode.optional(),
  hint: z.string().optional(),
  /** `rate_limited`: when polling resumes (epoch ms). */
  resumeAt: z.number().optional(),
});
export type UniverseStatus = z.infer<typeof UniverseStatus>;

const Key = z.string();
export const MapIssue = z.strictObject({
  key: Key, repo: RepoName, number: z.number().int(), title: z.string(), url: z.string(),
  assignees: z.array(z.string()), created: z.number(),
});
export const Issue = z.strictObject({
  key: Key, repo: RepoName, number: z.number().int(), title: z.string(), url: z.string(),
  map: Key.nullable(), blockers: z.array(Key), assignees: z.array(z.string()),
  closed: z.boolean(), created: z.number(), closedAt: z.number(),
  /** External Planet: a sub-issue in a repo outside the config (spec section 5). Absent means false. */
  external: z.boolean().optional(),
  /** Blockers in repos outside the config, `owner/repo#N`, shown as plain text in the detail card. */
  outsideBlockers: z.array(z.string()).optional(),
});
export const PullRequest = z.strictObject({
  key: Key, repo: RepoName, number: z.number().int(), title: z.string(), url: z.string(),
  draft: z.boolean(), closes: z.array(Key), created: z.number(),
});
export const ClosedPullRequest = z.strictObject({
  key: Key, repo: RepoName, number: z.number().int(), title: z.string(), url: z.string(),
  merged: z.boolean(), at: z.number(), closes: z.array(Key),
});
/** The Universe data, same shape as `@solaria/universe`'s `Universe`. */
export const UniverseData = z.strictObject({
  at: z.number(),
  repos: z.array(RepoName),
  maps: z.record(Key, MapIssue),
  issues: z.record(Key, Issue),
  prs: z.record(Key, PullRequest),
  closedPrs: z.record(Key, ClosedPullRequest),
});
export type UniverseData = z.infer<typeof UniverseData>;

/** No `solaria.config.json`: no GitHub data; the browser builds the demo Universe itself. */
export const DemoSnapshot = z.strictObject({
  mode: z.literal("demo"),
});

/** The full live picture, pushed whole whenever it changes (ADR 0003). */
export const LiveSnapshot = z.strictObject({
  mode: z.literal("live"),
  status: UniverseStatus,
  repos: z.array(RepoStatus),
  /** When GitHub was last checked (epoch ms), for "updated N ago". 0 before the first poll. */
  checkedAt: z.number(),
  /** How often the server checks GitHub while a browser is open (ms). Grows past 60 s to stay within the rate budget. */
  pollMs: z.number(),
  universe: UniverseData,
});
export type LiveSnapshot = z.infer<typeof LiveSnapshot>;

/** What `GET /api/snapshot` returns and what the SSE stream pushes as a snapshot. */
export const ServerSnapshot = z.discriminatedUnion("mode", [DemoSnapshot, LiveSnapshot]);
export type ServerSnapshot = z.infer<typeof ServerSnapshot>;

/** SSE: nothing changed on the last poll; the data is fresh as of `checkedAt`; `pollMs` as on the snapshot. */
export const FreshNote = z.strictObject({ checkedAt: z.number(), pollMs: z.number() });
export type FreshNote = z.infer<typeof FreshNote>;

/** `GET /api/history`: the Universes that changed in the last 3 hours, oldest first (the last is the current one). */
export const History = z.strictObject({ universes: z.array(UniverseData) });
export type History = z.infer<typeof History>;

/** SSE event names on `GET /api/events`. */
export const SSE_SNAPSHOT = "snapshot";
export const SSE_FRESH = "fresh";

/** One stage (a GitHub Actions job) of a Pipeline. `waiting` includes stages expected from the last good run. */
export const StageState = z.enum(["waiting", "running", "passed", "failed", "skipped"]);
export type StageState = z.infer<typeof StageState>;
export const Stage = z.strictObject({
  name: z.string(),
  state: StageState,
  /** Epoch ms; 0 when it has not started or ended. */
  startedAt: z.number(), endedAt: z.number(),
  /** The job's page on GitHub; empty for a stage GitHub has not listed yet. */
  url: z.string(),
  /** The step running now, or the first one that failed. `number` counts from 1 within `total`. */
  step: z.strictObject({ name: z.string(), number: z.number().int(), total: z.number().int() }).nullable(),
});
export type Stage = z.infer<typeof Stage>;
/** The latest run of one workflow for one open pull request (ADR 0007). */
export const Pipeline = z.strictObject({
  /** `owner/repo@runId`. */
  key: z.string(), repo: RepoName, pr: Key, name: z.string(), branch: z.string(), url: z.string(),
  /** The pull request's own title and page: a failed Pipeline outlives it on screen. */
  title: z.string(), prUrl: z.string(),
  state: StageState,
  startedAt: z.number(), endedAt: z.number(),
  /** The median duration (ms) of the workflow's last good runs; 0 when unknown. */
  usualMs: z.number(),
  stages: z.array(Stage),
});
export type Pipeline = z.infer<typeof Pipeline>;
/** SSE event `pipelines`: every known Pipeline, sent whole on connect and on every change. */
export const Pipelines = z.strictObject({ pipelines: z.array(Pipeline) });
export type Pipelines = z.infer<typeof Pipelines>;
export const SSE_PIPELINES = "pipelines";
