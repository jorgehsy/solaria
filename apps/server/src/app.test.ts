import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { History, Pipelines, ServerSnapshot } from "@solaria/contract";
import type { LiveSnapshot, Pipeline } from "@solaria/contract";
import { createApp } from "./app.ts";
import type { LiveFeed, PipelineFeed } from "./app.ts";

const live = (n: number): LiveSnapshot => ({
  mode: "live", status: { state: "ok" }, repos: [{ repo: "acme/web", ok: true, stale: false }], checkedAt: n, pollMs: 60_000,
  universe: { at: n, repos: ["acme/web"], maps: {}, issues: {}, prs: {}, closedPrs: {} },
});

let server: Server;
let base = "";
let current = live(1);
const listeners = new Set<Parameters<LiveFeed["subscribe"]>[0]>();
let watchers = 0;
const feed: LiveFeed = {
  subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  addWatcher: () => { watchers++; return () => { watchers--; }; },
};

beforeAll(async () => {
  server = createApp({ snapshot: () => current, feed, history: () => [live(1).universe, live(2).universe] }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

describe("GET /api/snapshot", () => {
  it("returns the snapshot in the contract's shape", async () => {
    const res = await fetch(`${base}/api/snapshot`);
    expect(ServerSnapshot.parse(await res.json())).toEqual(live(1));
  });
});

describe("GET /api/history", () => {
  it("returns the kept Universes, oldest first", async () => {
    const res = await fetch(`${base}/api/history`);
    expect(History.parse(await res.json()).universes.map((u) => u.at)).toEqual([1, 2]);
  });
});

describe("GET /api/events", () => {
  it("sends the snapshot on connect, then changes and fresh notes, and counts the watcher", async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: ctrl.signal });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (needle: string) => {
      while (!text.includes(needle)) text += dec.decode((await reader.read()).value);
    };
    await until("\n\n");
    expect(text).toContain("event: snapshot");
    expect(watchers).toBe(1);
    current = live(2);
    for (const fn of listeners) fn({ kind: "snapshot", snapshot: current });
    for (const fn of listeners) fn({ kind: "fresh", checkedAt: 3, pollMs: 60_000 });
    await until('{"checkedAt":3,"pollMs":60000}');
    expect(text).toContain('"checkedAt":2');
    expect(text).toContain("event: fresh");
    ctrl.abort();
    await new Promise((r) => setTimeout(r, 50));
    expect(watchers).toBe(0);
  });
});

const pipeline: Pipeline = { key: "acme/web@7", repo: "acme/web", pr: "acme/web!1", name: "CI", branch: "feat", url: "u", title: "t", prUrl: "u", state: "running", startedAt: 1, endedAt: 0, usualMs: 0, stages: [] };

describe("pipelines", () => {
  const read = async (url: string, needle: string) => {
    const ctrl = new AbortController();
    const reader = (await fetch(url, { signal: ctrl.signal })).body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (n: string) => { while (!text.includes(n)) text += dec.decode((await reader.read()).value); return text; };
    await until(needle);
    return { until, close: () => ctrl.abort() };
  };
  const listen = async (app: ReturnType<typeof createApp>) => {
    const s = app.listen(0, "127.0.0.1");
    await new Promise((r) => s.once("listening", r));
    return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => { s.closeAllConnections(); s.close(); } };
  };

  it("sends them after the snapshot and on each change, counts the watcher, and serves the same JSON", async () => {
    const subs = new Set<(p: Pipeline[]) => void>();
    let watching = 0;
    const pipelines: PipelineFeed = {
      current: () => [pipeline],
      subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
      addWatcher: () => { watching++; return () => { watching--; }; },
    };
    const s = await listen(createApp({ snapshot: () => live(1), pipelines }));
    expect(Pipelines.parse(await (await fetch(`${s.url}/api/pipelines`)).json())).toEqual({ pipelines: [pipeline] });
    const stream = await read(`${s.url}/api/events`, "event: pipelines");
    const text = await stream.until("acme/web@7");
    expect(text.indexOf("event: snapshot")).toBeLessThan(text.indexOf("event: pipelines"));
    expect(watching).toBe(1);
    for (const fn of subs) fn([]);
    await stream.until('event: pipelines\ndata: {"pipelines":[]}');
    stream.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(watching).toBe(0);
    expect(subs.size).toBe(0);
    s.close();
  });

  it("has an empty list and no event without a reader (demo)", async () => {
    const s = await listen(createApp({ snapshot: () => ({ mode: "demo" }), heartbeatMs: 10 }));
    expect(await (await fetch(`${s.url}/api/pipelines`)).json()).toEqual({ pipelines: [] });
    const stream = await read(`${s.url}/api/events`, "keep-alive\n\n");
    expect(await stream.until("demo")).not.toContain("event: pipelines");
    stream.close();
    s.close();
  });
});
