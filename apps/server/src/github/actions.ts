/**
 * The two GitHub Actions REST reads behind Pipelines (ADR 0007). A request with the last ETag that
 * answers `304` costs no rate limit, so the last body is reused. Never throws.
 */
import { DEFAULT_API_URL } from "./client.ts";
import type { RateInfo } from "./client.ts";

/** The fields of a workflow run we use. */
export interface ActionsRun {
  id: number;
  name?: string | null;
  workflow_id: number;
  run_number: number;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  head_branch: string | null;
  head_repository?: { full_name: string } | null;
  run_started_at?: string | null;
  updated_at: string;
}
/** The fields of a job we use. */
export interface ActionsJob {
  name: string;
  status: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url: string | null;
  steps?: { name: string; status: string; conclusion: string | null; number: number }[];
}

export type ActionsFailure = "no_permission" | "bad_token" | "rate_limited" | "network";
export type ActionsResult<T> =
  | { ok: true; data: T; etag: string | null; rate: RateInfo | null }
  | { ok: false; kind: ActionsFailure; message: string; rate: RateInfo | null; retryAfterMs?: number };
/** The last good body and its ETag. */
export interface Previous<T> {
  data: T;
  etag: string | null;
}

export type GetLike = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface ActionsOptions<T> {
  apiUrl?: string;
  fetch?: GetLike;
  timeoutMs?: number;
  previous?: Previous<T>;
}

/** The repo's latest 50 pull request runs, newest first. */
export function fetchRuns(repo: string, token: string, opts: ActionsOptions<ActionsRun[]> = {}): Promise<ActionsResult<ActionsRun[]>> {
  return get(`/repos/${repo}/actions/runs?event=pull_request&per_page=50`, "workflow_runs", token, opts);
}

/** The jobs of a run's latest attempt (GitHub's default filter). */
export function fetchJobs(repo: string, runId: number, token: string, opts: ActionsOptions<ActionsJob[]> = {}): Promise<ActionsResult<ActionsJob[]>> {
  return get(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, "jobs", token, opts);
}

async function get<T extends unknown[]>(path: string, field: string, token: string, opts: ActionsOptions<T>): Promise<ActionsResult<T>> {
  const doFetch: GetLike = opts.fetch ?? (globalThis.fetch as unknown as GetLike);
  const { previous } = opts;
  let rate: RateInfo | null = null;
  const fail = (kind: ActionsFailure, message: string, retryAfterMs?: number): ActionsResult<T> => ({ ok: false, kind, message, rate, ...(retryAfterMs ? { retryAfterMs } : {}) });
  try {
    const res = await doFetch((opts.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "") + path, {
      headers: {
        authorization: `bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "solaria",
        ...(previous?.etag ? { "if-none-match": previous.etag } : {}),
      },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
    });
    const remaining = res.headers.get("x-ratelimit-remaining");
    const limit = res.headers.get("x-ratelimit-limit");
    if (remaining !== null && limit !== null) {
      rate = { remaining: Number(remaining), limit: Number(limit), resetAt: Number(res.headers.get("x-ratelimit-reset") ?? 0) * 1000, cost: 0 };
    }
    if (res.status === 304 && previous) return { ok: true, data: previous.data, etag: previous.etag, rate };
    const retryAfter = Number(res.headers.get("retry-after"));
    if (res.status === 429 || (res.status === 403 && (rate?.remaining === 0 || res.headers.get("retry-after")))) {
      const untilReset = rate?.remaining === 0 && rate.resetAt ? rate.resetAt - Date.now() : 0;
      return fail("rate_limited", `GitHub rate limit (${res.status})`, retryAfter > 0 ? retryAfter * 1000 : Math.max(60_000, untilReset));
    }
    if (res.status === 401) return fail("bad_token", "GitHub rejected the token (401)");
    if (res.status === 403 || res.status === 404) return fail("no_permission", `GitHub refused Actions (${res.status})`);
    if (res.status !== 200) return fail("network", `GitHub answered ${res.status}`);
    const data = ((await res.json()) as Record<string, unknown> | null)?.[field];
    if (!Array.isArray(data)) return fail("network", `No ${field} in GitHub's answer`);
    return { ok: true, data: data as T, etag: res.headers.get("etag"), rate };
  } catch (e) {
    return fail("network", (e as Error).message);
  }
}
