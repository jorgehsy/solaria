import {
  diff, emptyMasks, emptyUniverse, holdFor, makeDemoUniverse, demoEvent, demoPipelines, release, freshFailure, simulatedPipeline, SIMULATION_MS, settle, viewOf, repoOf, seeded,
} from "@solaria/universe";
import type { DemoEventKind, IssueKey, Masks, PrKey, PullRequest, Simulation, Universe, UniverseEvent, View } from "@solaria/universe";
import type { LiveSnapshot, Pipeline, RepoStatus, UniverseStatus } from "@solaria/contract";
import { S } from "../ui/strings.ts";

/** One event plays every 1.5 s (spec section 7). */
export const QUEUE_GAP = 1500;
/** The Activity log shows the last 5 rows from the last 2 hours. */
export const LOG_WINDOW = 2 * 60 * 60 * 1000;
const LOG_MAX = 5;
/**
 * Browser gap rule (spec section 6): when the data was last checked more than 10 minutes before a new
 * snapshot (laptop asleep), redraw quietly like a first load and only list the changes in the log.
 */
export const GAP_MS = 10 * 60 * 1000;
/** The timeline reaches back 3 hours. */
export const TIMELINE_WINDOW = 3 * 60 * 60 * 1000;
/** A safety cap on timeline entries, whatever the window holds. */
const TIMELINE_MAX = 300;
/** Demo mode: how often the made-up pipelines move on. */
const DEMO_PIPELINES_MS = 1000;
/** Time for a demo Comet to play before what needed it goes on. */
const DEMO_COMET_MS = 3600;
/** A replay rests this long on the landed event before going back to the present. */
export const REPLAY_REST = 1800;

/** What an event touched: lit when its log row is hovered, framed when the camera travels to it. */
export interface Targets {
  issues: IssueKey[];
  maps: IssueKey[];
  repos: string[];
  prs: PrKey[];
}

export interface LogEntry {
  id: string;
  ev: UniverseEvent;
  at: number;
  /** Plays the "in" animation once. */
  fresh: boolean;
  targets: Targets;
}

/**
 * One event on the timeline. It keeps the Universes from just before and just after its snapshot
 * (shared references, never copies) so a click can redraw that moment and play the event again.
 */
export interface TimelineEntry {
  id: string;
  ev: UniverseEvent;
  at: number;
  before: Universe;
  after: Universe;
}

/** What the Scene must do for the controller. The Scene owns PixiJS; the controller never touches it. */
export interface SceneApi {
  ready(): boolean;
  /** `keepCam`: with `first`, snap everything in place but leave the camera where it is. */
  refresh(view: View, opts: { first: boolean; ev?: UniverseEvent; keepCam?: boolean }): void;
  /** Play the animation; call `done` when it has landed so held state can be dropped. */
  fx(ev: UniverseEvent, done: () => void): void;
  touring(): boolean;
  travelForEvent(t: Targets, done: () => void): void;
}

export type Mode = "loading" | "demo" | "live";

export interface ControllerState {
  mode: Mode;
  /** Live mode: the whole Universe's health and each repo's. */
  status: UniverseStatus;
  repos: RepoStatus[];
  log: LogEntry[];
  /** When the data was last checked (for "updated N ago"). */
  checkedAt: number;
  /** Live mode: how often the server checks GitHub (ms); 0 until the first snapshot. */
  pollMs: number;
  /** Every event of the last 3 hours, oldest first. */
  timeline: TimelineEntry[];
  /** The timeline entry being replayed, if any: the map shows that moment, not the present. */
  replay: { id: string; at: number } | null;
  /** The latest Pipelines of the open pull requests (ADR 0007). Never part of the Universe, the timeline or the log. */
  pipelines: Pipeline[];
}

/** The simulation is under way: it shows instead of its pull request's own Pipelines. Later only its failure stays, beside them. */
const standsIn = (s: Simulation | undefined, now: number) => !!s && now - s.startedAt < SIMULATION_MS;

/**
 * The browser's single source of truth: the latest Universe, the event queue, the masks that hold
 * new data back until its event plays, and the Activity log. React reads it with useSyncExternalStore.
 */
export class Controller {
  private latest: Universe = emptyUniverse();
  private masks: Masks = emptyMasks();
  private queue: UniverseEvent[] = [];
  private nextAt = 0;
  private holding = false;
  /** The event whose camera travel is under way: shifted off the queue but not yet played. */
  private travelling: UniverseEvent | null = null;
  private first = true;
  private scene: SceneApi | null = null;
  private listeners = new Set<() => void>();
  private state: ControllerState = { mode: "loading", status: { state: "loading" }, repos: [], log: [], checkedAt: 0, pollMs: 0, timeline: [], replay: null, pipelines: [] };
  private rng = seeded(Date.now() >>> 0);
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly reducedMotion: () => boolean;
  /** Bumped when a replay starts or ends, so callbacks from an older one do nothing. */
  private replayToken = 0;
  private replayTimer: ReturnType<typeof setTimeout> | undefined;
  /** Moves the made-up pipelines on: always in demo mode, and with live data while a simulation runs. */
  private demoTimer: ReturnType<typeof setInterval> | undefined;
  /** The Pipelines the server sent, without any simulated one. */
  private sent: Pipeline[] = [];
  /** Pipelines started from the demo panel. Each keeps its pull request, which a live update may take away. */
  private simulations = new Map<PrKey, Simulation & { pr: PullRequest }>();

  constructor(opts: { reducedMotion: () => boolean }) {
    this.reducedMotion = opts.reducedMotion;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.pump(performance.now()), 100);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopDemoPipelines();
  }
  private stopDemoPipelines(): void {
    clearInterval(this.demoTimer);
    this.demoTimer = undefined;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = (): ControllerState => this.state;
  private set(patch: Partial<ControllerState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  attachScene(scene: SceneApi | null): void {
    this.scene = scene;
    if (scene && !this.first && !this.state.replay) scene.refresh(this.view(), { first: true });
  }

  view(): View {
    return viewOf(this.latest, this.masks);
  }
  universe(): Universe {
    return this.latest;
  }

  /** Demo mode: the browser builds the demo Universe itself (no server data, no token). */
  startDemo(now = Date.now()): void {
    this.set({ mode: "demo", status: { state: "ok" } });
    this.ingest(makeDemoUniverse(now));
    this.runDemoPipelines(now);
  }
  private runDemoPipelines(now: number): void {
    this.stopDemoPipelines();
    this.demoTimer = setInterval(() => this.showPipelines(Date.now()), DEMO_PIPELINES_MS);
    this.showPipelines(now);
  }

  /** Every known Pipeline, whole each time. Listeners hear only of real changes. */
  pipelines(list: Pipeline[]): void {
    this.sent = list;
    this.showPipelines(Date.now());
  }
  private showPipelines(now: number): void {
    const demo = this.state.mode === "demo";
    const simulated: Pipeline[] = [];
    for (const [k, sim] of this.simulations) {
      const p = simulatedPipeline(sim.pr, sim, S.demo.simulatedName, now);
      if (standsIn(sim, now) || freshFailure(p, now)) simulated.push(p);
      else this.simulations.delete(k);
    }
    if (!demo && !this.simulations.size) this.stopDemoPipelines();
    const own = demo ? demoPipelines(this.latest, now) : this.sent;
    const list = [...own.filter((p) => !standsIn(this.simulations.get(p.pr), now)), ...simulated];
    if (JSON.stringify(list) !== JSON.stringify(this.state.pipelines)) this.set({ pipelines: list });
  }

  /**
   * A demo-panel button: run a pretend pipeline on an open pull request, one with no simulation under way.
   * With none left, a Comet brings a new pull request first. `onStart` gets what to frame.
   */
  simulatePipeline(fails: boolean, onStart: (t: Targets) => void): void {
    const free = () => Object.values(this.latest.prs).filter((p) => !standsIn(this.simulations.get(p.key), Date.now()));
    const list = free(), pr = list[Math.floor(this.rng() * list.length)];
    if (!pr) {
      this.demo("comet");
      setTimeout(() => { if (free().length) this.simulatePipeline(fails, onStart); }, DEMO_COMET_MS);
      return;
    }
    const now = Date.now();
    this.simulations.set(pr.key, { startedAt: now, fails, pr });
    this.runDemoPipelines(now);
    // The black hole is at the Galaxy's edge: frame the whole Galaxy.
    onStart({ issues: [], maps: [], repos: [pr.repo], prs: [] });
  }

  /** A live snapshot from the server: its health, then its Universe. */
  live(snap: LiveSnapshot): void {
    if (this.state.mode === "demo") {
      this.stopDemoPipelines();
      this.simulations.clear();
      this.set({ pipelines: [] });
    }
    // The first snapshot with data draws quietly, like a first load: no storm of Rifts.
    const last = this.state.checkedAt;
    if (last === 0 && snap.checkedAt > 0) this.first = true;
    const quiet = last > 0 && snap.checkedAt - last > GAP_MS;
    this.set({ mode: "live", status: snap.status, repos: snap.repos, pollMs: snap.pollMs });
    // A rejected token draws no Galaxies: only the card in empty space.
    const rejected = snap.status.state === "error" && snap.status.code === "bad_token";
    this.ingest(rejected ? { ...snap.universe, repos: [] } : snap.universe, { quiet });
    this.set({ checkedAt: snap.checkedAt });
  }

  /** Nothing changed on the server's last poll. */
  fresh(checkedAt: number, pollMs: number): void {
    this.set({ checkedAt, pollMs });
  }

  /**
   * A new snapshot. The first one draws quietly; later ones are diffed and played as events.
   * `quiet` (after a long gap) shows everything at once and only logs what changed.
   */
  ingest(next: Universe, opts: { quiet?: boolean } = {}): void {
    if (this.first) {
      this.first = false;
      this.latest = next;
      this.set({ checkedAt: next.at });
      this.scene?.refresh(this.view(), { first: true });
      return;
    }
    const prev = this.latest;
    const evs = diff(prev, next, next.at);
    this.record(prev, next, evs);
    // During a replay the map shows the past: new data is taken in and queued, and drawn when it ends.
    const draw = !this.state.replay;
    if (opts.quiet) {
      // Events not played yet are listed too; nothing is animated or held back.
      const missed = [...(this.travelling ? [this.travelling] : []), ...this.queue, ...evs];
      this.queue = [];
      this.travelling = null;
      this.masks = emptyMasks();
      this.latest = next;
      this.set({ checkedAt: next.at });
      if (draw) this.scene?.refresh(this.view(), { first: true });
      this.pushLog(missed, false);
      return;
    }
    holdFor(prev, next, evs, this.masks);
    this.latest = next;
    this.queue.push(...evs);
    this.set({ checkedAt: next.at });
    if (draw) this.scene?.refresh(this.view(), { first: false });
  }

  /** A demo-panel button. When there is nothing to act on, it plays the needed event first. */
  demo(kind: DemoEventKind): void {
    const r = demoEvent(this.latest, kind, { rng: this.rng, now: Date.now(), live: this.state.mode === "live" });
    if (r.kind === "ok") {
      this.ingest(r.next);
      return;
    }
    this.demo(r.first);
    if (r.first === "comet") setTimeout(() => this.demo(kind), DEMO_COMET_MS);
  }

  pending(): number {
    return this.queue.length;
  }

  pump(now: number): void {
    if (this.holding || this.state.replay || !this.queue.length || now < this.nextAt) return;
    const ev = this.queue.shift();
    if (!ev) return;
    this.nextAt = now + QUEUE_GAP;
    const t = this.targetsOf(ev);
    // On the Auto tour, the camera first frames every event and rests on it before it plays.
    if (this.scene?.touring()) {
      this.holding = true;
      this.travelling = ev;
      this.scene.travelForEvent(t, () => {
        this.holding = false;
        // A gap redraw while travelling already showed and logged this event.
        if (this.travelling !== ev) return;
        this.travelling = null;
        // A replay cut the travel short: the event waits at the head of the queue until it ends.
        if (this.state.replay) { this.queue.unshift(ev); return; }
        this.nextAt = performance.now() + QUEUE_GAP;
        this.play(ev);
      });
      return;
    }
    this.play(ev);
  }

  private play(ev: UniverseEvent): void {
    release(ev, this.masks);
    const scene = this.scene;
    const animate = !!scene && scene.ready() && !this.reducedMotion();
    scene?.refresh(this.view(), { first: false, ev: animate ? ev : undefined });
    const done = () => {
      settle(ev, this.masks);
      this.scene?.refresh(this.view(), { first: false });
    };
    if (animate && scene) scene.fx(ev, done);
    else done();
    this.pushLog([ev], true);
  }

  private pushLog(evs: UniverseEvent[], fresh: boolean): void {
    if (!evs.length) return;
    const now = Date.now();
    const rows = evs.map((ev): LogEntry => ({ id: Math.random().toString(36).slice(2), ev, at: Math.min(now, ev.at || now), fresh, targets: this.targetsOf(ev) }));
    // Stable sort: events from one snapshot keep their play order.
    const log = [...this.state.log, ...rows].sort((a, b) => a.at - b.at).slice(-LOG_MAX);
    this.set({ log });
  }

  /**
   * Timeline entries for one snapshot's events, placed when Solaria saw them (the snapshot's time),
   * not at the issue's creation: a reopened issue is a Rift now, even if it was opened last week.
   */
  private record(before: Universe, after: Universe, evs: readonly UniverseEvent[]): void {
    if (!evs.length) return;
    const seen = after.at || Date.now();
    const rows = evs.map((ev): TimelineEntry => ({ id: Math.random().toString(36).slice(2), ev, at: seen, before, after }));
    this.setTimeline([...this.state.timeline, ...rows]);
  }
  private setTimeline(rows: TimelineEntry[], now = Date.now()): void {
    const timeline = rows.filter((e) => now - e.at < TIMELINE_WINDOW).sort((a, b) => a.at - b.at).slice(-TIMELINE_MAX);
    this.set({ timeline });
  }

  /**
   * After a reload: rebuild the timeline from the Universes the server kept (oldest first). Each
   * neighbouring pair is diffed like live snapshots. Does nothing once the timeline has entries.
   */
  seedHistory(universes: readonly Universe[]): void {
    if (this.state.timeline.length) return;
    const rows: TimelineEntry[] = [];
    for (let i = 1; i < universes.length; i++) {
      const a = universes[i - 1], b = universes[i];
      if (!a || !b || b.at > this.latest.at) continue;
      const seen = b.at;
      for (const ev of diff(a, b, seen)) rows.push({ id: Math.random().toString(36).slice(2), ev, at: seen, before: a, after: b });
    }
    if (rows.length) this.setTimeline(rows);
  }

  /**
   * Play a timeline event again: redraw the map as it was right after that snapshot with the event
   * held back, fly to it, play it, rest, then go back to the present. Live events wait in the queue.
   */
  replay(id: string): void {
    const e = this.state.timeline.find((x) => x.id === id);
    const scene = this.scene;
    if (!e || !scene || !scene.ready()) return;
    clearTimeout(this.replayTimer);
    const token = ++this.replayToken;
    this.set({ replay: { id: e.id, at: e.at } });
    const masks = emptyMasks();
    holdFor(e.before, e.after, [e.ev], masks);
    scene.refresh(viewOf(e.after, masks), { first: true, keepCam: true });
    const t = this.targetsOf(e.ev, e.after);
    scene.travelForEvent(t, () => {
      if (token !== this.replayToken) return;
      release(e.ev, masks);
      const animate = !this.reducedMotion();
      scene.refresh(viewOf(e.after, masks), { first: false, ev: animate ? e.ev : undefined });
      const done = () => {
        if (token !== this.replayToken) return;
        settle(e.ev, masks);
        scene.refresh(viewOf(e.after, masks), { first: false });
        this.replayTimer = setTimeout(() => { if (token === this.replayToken) this.endReplay(); }, REPLAY_REST);
      };
      if (animate) scene.fx(e.ev, done);
      else done();
    });
  }

  /** Back to the present (Esc, or on its own after the replayed event lands). */
  endReplay(): void {
    if (!this.state.replay) return;
    this.replayToken++;
    clearTimeout(this.replayTimer);
    this.set({ replay: null });
    this.scene?.refresh(this.view(), { first: true, keepCam: true });
    this.nextAt = performance.now() + QUEUE_GAP;
  }

  /** Drop timeline entries older than 3 hours. */
  pruneTimeline(now = Date.now()): void {
    const tl = this.state.timeline;
    if (tl.some((e) => now - e.at >= TIMELINE_WINDOW)) this.setTimeline(tl, now);
  }

  /** Drop rows older than the log window, keeping at least the newest. */
  pruneLog(now = Date.now()): void {
    const log = this.state.log;
    const keep = log.filter((e, i) => now - e.at < LOG_WINDOW || i === log.length - 1);
    if (keep.length !== log.length) this.set({ log: keep });
  }

  markLogSeen(id: string): void {
    const e = this.state.log.find((x) => x.id === id);
    if (e) e.fresh = false;
  }

  /** What an event touched, read from `u` (default: the present) for where its issues live. */
  targetsOf(ev: UniverseEvent, u?: Universe): Targets {
    const t: Targets = { issues: [], maps: [], repos: [ev.repo], prs: [] };
    switch (ev.type) {
      case "bigbang": t.maps.push(ev.map); t.issues.push(...ev.kids); break;
      case "rift": case "close": t.issues.push(ev.issue); break;
      case "flare": case "adopt": t.issues.push(ev.issue); t.maps.push(ev.map); break;
      case "comet": t.prs.push(ev.pr); t.issues.push(...ev.closes); break;
      case "supernova": t.prs.push(ev.pr); t.issues.push(...ev.issues); break;
      case "prgone": t.prs.push(ev.pr); break;
    }
    const v = u ? null : this.view();
    const base = u ?? this.latest;
    for (const k of t.issues) {
      const i = v?.issues.get(k) ?? base.issues[k];
      if (i?.map) t.maps.push(i.map);
      t.repos.push(i ? i.repo : repoOf(k));
    }
    return { issues: [...new Set(t.issues)], maps: [...new Set(t.maps)], repos: [...new Set(t.repos)], prs: [...new Set(t.prs)] };
  }
}
