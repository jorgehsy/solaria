import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyUniverse, issueKey, makeDemoUniverse } from "@solaria/universe";
import type { Issue, Universe, UniverseEvent, View } from "@solaria/universe";
import type { LiveSnapshot } from "@solaria/contract";
import { Controller, GAP_MS, QUEUE_GAP, REPLAY_REST } from "./controller.ts";
import type { SceneApi, Targets } from "./controller.ts";

const REPO = "acme/web";
const MIN = 60_000;
const T0 = 1_700_000_000_000;

function issue(n: number, o: Partial<Issue> = {}): Issue {
  return {
    key: issueKey(REPO, n), repo: REPO, number: n, title: `Issue ${n}`, url: `https://github.com/${REPO}/issues/${n}`,
    map: null, blockers: [], assignees: [], closed: false, created: T0, closedAt: 0, ...o,
  };
}

function uni(at: number, numbers: number[]): Universe {
  const u = { ...emptyUniverse([REPO]), at };
  for (const n of numbers) u.issues[issueKey(REPO, n)] = issue(n);
  return u;
}

function snap(checkedAt: number, numbers: number[]): LiveSnapshot {
  return {
    mode: "live", checkedAt, pollMs: 60_000, status: { state: "ok" }, repos: [{ repo: REPO, ok: true, stale: false }],
    universe: uni(checkedAt, numbers),
  } as LiveSnapshot;
}

/** A Scene stand-in that records what the controller asked of it. */
class FakeScene implements SceneApi {
  refreshes: { view: View; first: boolean; ev?: UniverseEvent; keepCam?: boolean }[] = [];
  played: UniverseEvent[] = [];
  tour = false;
  pendingTravel: (() => void) | null = null;
  ready() { return true; }
  refresh(view: View, opts: { first: boolean; ev?: UniverseEvent; keepCam?: boolean }) { this.refreshes.push({ view, ...opts }); }
  fx(ev: UniverseEvent, done: () => void) { this.played.push(ev); done(); }
  touring() { return this.tour; }
  travelForEvent(_t: Targets, done: () => void) { this.pendingTravel = done; }
}

function setup() {
  const c = new Controller({ reducedMotion: () => false });
  const scene = new FakeScene();
  c.attachScene(scene);
  return { c, scene };
}

const drain = (c: Controller) => {
  for (let t = 0; c.pending() > 0; t += QUEUE_GAP) c.pump(1e12 + t);
};
const tags = (c: Controller) => c.getState().log.map((e) => e.ev.type);

describe("Controller: live snapshots", () => {
  it("draws the first snapshot quietly, with no events", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1, 2]));
    expect(c.pending()).toBe(0);
    expect(scene.refreshes.at(-1)?.first).toBe(true);
    expect(c.getState().log).toEqual([]);
  });

  it("animates a change under 10 minutes: one event per 1.5 s, each with an Activity row", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1, 2]));
    c.live(snap(T0 + MIN, [2, 3, 4]));
    expect(c.pending()).toBe(3);
    // New issues stay hidden until their event plays.
    expect(c.view().issues.has(issueKey(REPO, 3))).toBe(false);

    c.pump(1e12);
    expect(scene.played.map((e) => e.type)).toEqual(["rift"]);
    c.pump(1e12 + QUEUE_GAP - 1);
    expect(scene.played).toHaveLength(1);
    c.pump(1e12 + QUEUE_GAP);
    expect(scene.played).toHaveLength(2);
    drain(c);
    expect(scene.played.map((e) => e.type)).toEqual(["rift", "rift", "close"]);
    expect(tags(c)).toEqual(["rift", "rift", "close"]);
    expect(c.getState().log.every((e) => e.fresh)).toBe(true);
  });

  it("redraws quietly after a gap over 10 minutes and lists the changes in the Activity log", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1, 2]));
    scene.refreshes = [];
    c.live(snap(T0 + GAP_MS + 1, [2, 3]));

    expect(c.pending()).toBe(0);
    expect(scene.played).toEqual([]);
    expect(scene.refreshes).toHaveLength(1);
    expect(scene.refreshes[0]?.first).toBe(true);
    expect(scene.refreshes[0]?.ev).toBeUndefined();
    // Everything is shown at once: nothing held back for an animation.
    const v = c.view();
    expect([...v.issues.keys()].sort()).toEqual([issueKey(REPO, 2), issueKey(REPO, 3)]);
    expect(tags(c).sort()).toEqual(["close", "rift"]);
    // Quiet rows do not play the "in" animation.
    expect(c.getState().log.every((e) => !e.fresh)).toBe(true);
  });

  it("measures the gap from the last time the data was checked, including still-fresh notes", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1]));
    c.fresh(T0 + 6 * MIN, 60_000);
    c.fresh(T0 + 12 * MIN, 60_000);
    c.live(snap(T0 + 13 * MIN, [1, 2]));
    expect(c.pending()).toBe(1);
    c.pump(1e12);
    expect(scene.played.map((e) => e.type)).toEqual(["rift"]);
  });

  it("animates at exactly 10 minutes", () => {
    const { c } = setup();
    c.live(snap(T0, [1]));
    c.live(snap(T0 + GAP_MS, [1, 2]));
    expect(c.pending()).toBe(1);
  });

  it("logs events still waiting in the queue when a gap redraws, without playing them", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1]));
    c.live(snap(T0 + MIN, [1, 2, 3]));
    c.pump(1e12); // plays #2, #3 still queued
    c.live(snap(T0 + MIN + GAP_MS + 1, [1, 2, 3, 4]));
    expect(c.pending()).toBe(0);
    expect(scene.played).toHaveLength(1);
    expect(c.getState().log.map((e) => e.ev.type === "rift" && e.ev.issue)).toEqual([
      issueKey(REPO, 2), issueKey(REPO, 3), issueKey(REPO, 4),
    ]);
    expect(c.view().issues.size).toBe(4);
  });

  it("drops an event whose camera travel was cut short by a gap redraw, logging it once", () => {
    const { c, scene } = setup();
    scene.tour = true;
    c.live(snap(T0, [1]));
    c.live(snap(T0 + MIN, [1, 2]));
    c.pump(1e12); // starts travelling to #2
    expect(scene.pendingTravel).not.toBeNull();
    c.live(snap(T0 + MIN + GAP_MS + 1, [1, 2, 3]));
    scene.pendingTravel?.();
    expect(scene.played).toEqual([]);
    expect(tags(c)).toEqual(["rift", "rift"]);
    // The queue moves on after the dropped travel.
    c.live(snap(T0 + 2 * MIN + GAP_MS, [1, 2, 3, 4]));
    expect(c.pending()).toBe(1);
  });

  it("starts quietly again when the first snapshot with data follows a loading one", () => {
    const { c } = setup();
    c.live(snap(0, []));
    c.live(snap(T0, [1, 2]));
    expect(c.pending()).toBe(0);
    expect(c.getState().log).toEqual([]);
  });
});

describe("Controller: timeline and replay", () => {
  beforeEach(() => { vi.useFakeTimers({ now: T0 + 5 * MIN, toFake: ["Date", "setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });
  it("puts each event of a snapshot on the timeline with the Universes around it", () => {
    const { c } = setup();
    c.live(snap(T0, [1]));
    c.live(snap(T0 + MIN, [1, 2]));
    const tl = c.getState().timeline;
    expect(tl.map((e) => e.ev.type)).toEqual(["rift"]);
    expect(Object.keys(tl[0]!.before.issues)).toEqual([issueKey(REPO, 1)]);
    expect(Object.keys(tl[0]!.after.issues)).toEqual([issueKey(REPO, 1), issueKey(REPO, 2)]);
  });

  it("rebuilds the timeline from the server's history after a reload, only once", () => {
    const { c } = setup();
    c.live(snap(T0 + 2 * MIN, [1, 2, 3]));
    c.seedHistory([uni(T0, [1]), uni(T0 + MIN, [1, 2]), uni(T0 + 2 * MIN, [1, 2, 3])]);
    expect(c.getState().timeline.map((e) => e.ev.type)).toEqual(["rift", "rift"]);
    c.seedHistory([uni(T0, []), uni(T0 + MIN, [9])]);
    expect(c.getState().timeline).toHaveLength(2);
  });

  it("drops entries older than 3 hours", () => {
    const { c } = setup();
    c.live(snap(T0, [1]));
    c.live(snap(T0 + MIN, [1, 2]));
    c.pruneTimeline(T0 + MIN + 3 * 60 * MIN + 1);
    expect(c.getState().timeline).toEqual([]);
  });

  it("replays an event on the map as it was, holds live events, then returns to the present", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1]));
    c.live(snap(T0 + MIN, [1, 2]));
    drain(c);
    const id = c.getState().timeline[0]!.id;
    scene.refreshes = [];
    scene.played = [];
    c.replay(id);
    expect(c.getState().replay?.id).toBe(id);
    // The moment before the event: #2 held back.
    expect([...scene.refreshes[0]!.view.issues.keys()]).toEqual([issueKey(REPO, 1)]);
    // A live snapshot during the replay is queued, not drawn or played.
    c.live(snap(T0 + 2 * MIN, [1, 2, 3]));
    expect(scene.refreshes).toHaveLength(1);
    c.pump(1e13);
    expect(c.pending()).toBe(1);
    scene.pendingTravel?.();
    expect(scene.played.map((e) => e.type)).toEqual(["rift"]);
    expect([...scene.refreshes.at(-1)!.view.issues.keys()]).toEqual([issueKey(REPO, 1), issueKey(REPO, 2)]);
    vi.advanceTimersByTime(REPLAY_REST);
    expect(c.getState().replay).toBeNull();
    expect(scene.refreshes.at(-1)).toMatchObject({ first: true, keepCam: true });
    // Back in the present, the held live event plays.
    c.pump(1e14);
    expect(scene.played.map((e) => e.type)).toEqual(["rift", "rift"]);
  });

  it("ends a replay early on request and ignores its late callbacks", () => {
    const { c, scene } = setup();
    c.live(snap(T0, [1]));
    c.live(snap(T0 + MIN, [1, 2]));
    drain(c);
    c.replay(c.getState().timeline[0]!.id);
    c.endReplay();
    expect(c.getState().replay).toBeNull();
    const n = scene.played.length;
    scene.pendingTravel?.();
    expect(scene.played).toHaveLength(n);
  });
});

describe("Controller: pipelines", () => {
  afterEach(() => vi.useRealTimers());

  it("tells listeners only when the pipelines change", () => {
    const { c } = setup();
    const fn = vi.fn();
    c.subscribe(fn);
    c.pipelines([]);
    expect(fn).not.toHaveBeenCalled();
    const p = { key: "a/b@1", repo: "a/b", pr: "a/b!1", name: "CI", branch: "x", url: "u", title: "t", prUrl: "p", state: "running" as const, startedAt: T0, endedAt: 0, usualMs: 0, stages: [] };
    c.pipelines([p]);
    c.pipelines([{ ...p }]);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(c.getState().pipelines).toEqual([p]);
    expect(c.getState().timeline).toEqual([]);
  });

  it("refreshes made-up pipelines in demo mode until stopped", () => {
    vi.useFakeTimers({ now: T0 });
    const { c } = setup();
    c.startDemo(T0);
    const first = c.getState().pipelines;
    expect(first.length).toBeGreaterThan(0);
    vi.advanceTimersByTime(200_000);
    expect(c.getState().pipelines).not.toEqual(first);
    c.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("runs a simulated pipeline in place of a live one, gives the real one back, and keeps the failure half an hour", () => {
    vi.useFakeTimers({ now: T0 });
    const { c } = setup();
    const u = makeDemoUniverse(T0);
    const key = Object.keys(u.prs)[0]!;
    c.live({ mode: "live", status: { state: "ok" }, repos: [], checkedAt: T0, pollMs: 60_000, universe: { ...u, prs: { [key]: u.prs[key]! } } });
    const real = { key: "a/b@1", repo: u.prs[key]!.repo, pr: key, name: "CI", branch: "x", url: "u", title: "t", prUrl: "p", state: "passed" as const, startedAt: T0, endedAt: T0, usualMs: 0, stages: [] };
    c.pipelines([real]);
    const framed = vi.fn();
    c.simulatePipeline(true, framed);
    expect(framed).toHaveBeenCalledWith({ issues: [], maps: [], repos: [u.prs[key]!.repo], prs: [] });
    expect(c.getState().pipelines).toMatchObject([{ pr: key, name: "Simulated CI", state: "running" }]);
    // News from the server does not end it early.
    c.pipelines([{ ...real, usualMs: 5 }]);
    vi.advanceTimersByTime(12_000);
    expect(c.getState().pipelines).toMatchObject([{ name: "Simulated CI", state: "failed" }]);
    vi.advanceTimersByTime(60_000);
    expect(c.getState().pipelines).toMatchObject([{ name: "CI", usualMs: 5 }, { name: "Simulated CI", state: "failed" }]);
    // Not even its pull request leaving takes it away.
    c.live({ mode: "live", status: { state: "ok" }, repos: [], checkedAt: T0 + 60_000, pollMs: 60_000, universe: { ...u, prs: {} } });
    c.pipelines([]);
    vi.advanceTimersByTime(28 * 60_000);
    expect(c.getState().pipelines).toMatchObject([{ name: "Simulated CI", state: "failed" }]);
    vi.advanceTimersByTime(2 * 60_000);
    expect(c.getState().pipelines).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    c.stop();
  });

  it("brings a new pull request first when none is free", () => {
    vi.useFakeTimers({ now: T0 });
    const { c } = setup();
    c.live({ mode: "live", status: { state: "ok" }, repos: [], checkedAt: T0, pollMs: 60_000, universe: { ...makeDemoUniverse(T0), prs: {} } });
    c.simulatePipeline(false, () => undefined);
    expect(c.getState().pipelines).toEqual([]);
    vi.advanceTimersByTime(4000);
    expect(c.getState().pipelines).toMatchObject([{ name: "Simulated CI", state: "running" }]);
    c.stop();
  });
});
