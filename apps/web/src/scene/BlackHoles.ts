import { Container, Graphics, Sprite, Texture } from "pixi.js";
import { HOLE_R, assignHoles, holeOf, numberOf } from "@solaria/universe";
import type { Pipeline, PrKey, PullRequest } from "@solaria/universe";

const TAU = Math.PI * 2;
/** On-screen radius of the dark centre, in nodeK units, before the cap that keeps it inside its spot. */
const RADIUS = 10;
/** Smallest on-screen radius, so a failure can still be seen from afar. */
const MIN_PX = 4;
/** Everything inside a hole is measured in radii of its dark centre. The disc is seen from low above, a little askew. */
const TILT = 0.27, ROLL = -0.42;
const DUST = 46;
/** Dust starts at most this far out: past the disc, short of the outermost Planets. */
const DUST_FAR = 4.6;
const GROW_S = 1.1, SHRINK_S = 0.9;
const HOT = 0xffc9a0;

/** The pull request a black hole's card is about. `open`: it is still open on screen. */
export interface HolePr { repo: string; number: number; title: string; url: string; draft: boolean; open: boolean }
/** What the Scene hovers: a black hole on screen. x/y are world units, px its radius on screen. */
export interface HoleTarget { hole: true; pr: HolePr; prs: PrKey[]; x: number; y: number; px: number; on: boolean }

interface Gal { x: number; y: number }
interface Palette { ice: number; sky: number; blue: number; orange: number }
export interface HoleFrame {
  k: number; T: number; dt: number; calm: boolean;
  /** On-screen px of one nodeK unit. */
  unit: number;
  galaxies: ReadonlyMap<string, Gal>;
  alphaOf: (repo: string, prs: readonly PrKey[]) => number;
  onScreen: (x: number, y: number, r: number) => boolean;
}

/**
 * The black holes of pull requests whose checks run or just failed (ADR 0007), each at one of the
 * free spots the layout keeps around its Galaxy.
 */
export class BlackHoles {
  readonly layer = new Container();
  /** By `repo:spot`. */
  private all = new Map<string, Hole>();
  private held = new Map<string, Map<PrKey, number>>();

  constructor(private readonly tex: { dot: Texture; glow: Texture }, private readonly C: Palette) {}

  sync(pipes: ReadonlyMap<PrKey, Pipeline[]>, prs: ReadonlyMap<PrKey, PullRequest>, spots: ReadonlyMap<string, { dx: number; dy: number }[]>, now: number): void {
    const byRepo = new Map<string, PrKey[]>();
    for (const [key, list] of pipes) {
      const repo = list[0]?.repo;
      if (repo && holeOf(list, now)) byRepo.set(repo, [...(byRepo.get(repo) ?? []), key]);
    }
    const want = new Set<string>();
    const held = new Map<string, Map<PrKey, number>>();
    for (const [repo, keys] of byRepo) {
      const places = spots.get(repo) ?? [];
      const at = assignHoles(this.held.get(repo) ?? new Map<PrKey, number>(), keys.sort(), places.length);
      held.set(repo, at);
      places.forEach((spot, n) => {
        const own = keys.filter((k) => at.get(k) === n);
        // The card opens on a failed one when there is any.
        const lead = own.find((k) => holeOf(pipes.get(k) ?? [], now) === "failed") ?? own[0];
        const run = lead && pipes.get(lead)?.[0];
        if (!run) return;
        const id = `${repo}:${n}`;
        want.add(id);
        const p = prs.get(lead);
        const pr: HolePr = { repo, number: numberOf(lead), title: p?.title ?? run.title, url: p?.url ?? run.prUrl, draft: !!p?.draft, open: !!p };
        let h = this.all.get(id);
        if (!h) {
          h = new Hole(repo, pr, spot, this.tex, this.C);
          this.all.set(id, h);
          this.layer.addChild(h.box);
        }
        h.target.pr = pr;
        h.target.prs = own;
        h.spot = spot;
        h.leaving = false;
        h.failed = own.some((k) => holeOf(pipes.get(k) ?? [], now) === "failed");
      });
    }
    this.held = held;
    for (const [id, h] of this.all) if (!want.has(id)) h.leaving = true;
  }

  targets(): HoleTarget[] {
    return [...this.all.values()].filter((h) => h.target.on).map((h) => h.target);
  }
  /** Something moves fast enough to want every frame: a hole at work, arriving or leaving. */
  busy(): boolean {
    return [...this.all.values()].some((h) => h.busy());
  }

  frame(f: HoleFrame): void {
    for (const [id, h] of this.all) {
      const G = f.galaxies.get(h.repo);
      if (G && h.draw(f, G)) continue;
      h.target.on = false;
      h.box.destroy({ children: true });
      this.all.delete(id);
    }
  }
}

interface Dust { sp: Sprite; u: number; a: number; far: number; speed: number; size: number; stream: boolean }

class Hole {
  readonly box = new Container();
  readonly target: HoleTarget;
  failed = false;
  leaving = false;
  /** 0 to 1 while it appears, back to 0 as it goes. */
  private ap = 0;
  private hot = 0;
  private spin = 0;
  private readonly phase = Math.random() * 10;
  private readonly halo: Sprite;
  private readonly arch: Sprite;
  private readonly discs: [Sprite, Sprite];
  private readonly jets = new Graphics();
  private readonly rim = new Graphics();
  private readonly dust: Dust[] = [];
  private at: { dx: number; dy: number };

  constructor(readonly repo: string, pr: HolePr, public spot: { dx: number; dy: number }, tex: { dot: Texture; glow: Texture }, private readonly C: Palette) {
    this.target = { hole: true, pr, prs: [], x: 0, y: 0, px: 0, on: false };
    this.at = { ...spot };
    this.halo = add(tex.glow);
    this.arch = add(archTex());
    this.discs = [add(discTex()), add(discTex())];
    const plane = new Container(), turned = new Container(), shadow = new Graphics();
    plane.scale.y = TILT;
    plane.addChild(...this.discs);
    turned.rotation = ROLL;
    shadow.poly(shadowShape()).fill(0x000000);
    this.rim.circle(0, 0, 1.05).stroke({ width: 0.09, color: 0xffffff });
    for (const s of [-1, 1]) {
      this.jets.poly([-0.42, 0, 0.42, 0, 0.1, s * 3.3, -0.1, s * 3.3]).fill({ color: C.orange, alpha: 0.25 });
      this.jets.poly([-0.17, 0, 0.17, 0, 0.03, s * 2.9, -0.03, s * 2.9]).fill({ color: HOT, alpha: 0.7 });
    }
    turned.addChild(this.jets, plane, this.arch, shadow, this.rim);
    for (let i = 0; i < DUST; i++) {
      const sp = add(tex.dot);
      turned.addChild(sp);
      this.dust.push({ sp, u: Math.random(), a: Math.random() * TAU, far: 0.6 + Math.random() * 0.4, speed: 0.17 + Math.random() * 0.14, size: 0.28 + Math.random() * 0.16, stream: i % 2 === 0 });
    }
    this.box.addChild(this.halo, turned);
  }

  busy(): boolean {
    return this.box.visible && (!this.failed || this.leaving || this.ap < 1);
  }

  /** Returns false once it is gone. */
  draw(f: HoleFrame, G: Gal): boolean {
    const { C } = this, { dt, calm, k } = f;
    if (this.leaving) this.ap = calm ? 0 : Math.max(0, this.ap - dt / SHRINK_S);
    else this.ap = calm ? 1 : Math.min(1, this.ap + dt / GROW_S);
    if (this.leaving && this.ap <= 0) return false;
    const ease = calm ? 1 : 1 - Math.exp(-dt / 0.5);
    this.at.dx += (this.spot.dx - this.at.dx) * ease;
    this.at.dy += (this.spot.dy - this.at.dy) * ease;
    const px = Math.max(MIN_PX, Math.min(RADIUS * f.unit, HOLE_R * k));
    const t = this.target;
    t.x = G.x + this.at.dx;
    t.y = G.y + this.at.dy;
    t.px = px * 2.2;
    t.on = !this.leaving && this.ap > 0.4;
    this.hot += ((this.failed ? 1 : 0) - this.hot) * (calm ? 1 : Math.min(1, dt * 2));
    this.box.visible = f.onScreen(t.x, t.y, px * 6);
    if (!this.box.visible) return true;

    const grow = this.leaving ? this.ap * this.ap : 1 - Math.pow(1 - this.ap, 3);
    this.box.position.set(t.x, t.y);
    this.box.scale.set((grow * px) / k);
    this.box.alpha = f.alphaOf(this.repo, t.prs);
    if (!calm) this.spin += dt * (this.leaving ? 9 : 1.5);
    const T = f.T + this.phase;
    const main = mix(C.sky, C.orange, this.hot), bright = mix(C.ice, HOT, this.hot);
    // A slow, uneven dimming while failed: an ember, never a flash.
    const dim = calm ? 0 : this.hot * 0.22 * Math.abs(Math.sin(T * 1.9) * Math.sin(T * 0.8));

    this.halo.tint = mix(C.blue, C.orange, this.hot);
    this.halo.alpha = 0.55 - dim;
    this.halo.scale.set(10 / 128);
    this.discs.forEach((d, i) => {
      d.tint = i ? bright : main;
      d.rotation = this.spin * (i ? 1.55 : 1) + i * 2;
      d.scale.set((i ? 4.6 : 6.6) / 256);
      d.alpha = 1 - dim;
    });
    this.arch.tint = this.rim.tint = bright;
    this.arch.scale.set(3.5 / 128);
    this.arch.alpha = this.rim.alpha = 0.95 - dim;
    // Failed: two jets as well as orange, so it does not rely on colour alone.
    this.jets.visible = this.hot > 0.02;
    this.jets.alpha = this.hot;
    this.jets.scale.y = this.hot * (calm ? 1 : 0.95 + 0.05 * Math.sin(T * 2));
    this.drawDust(dt, calm, main, bright);
    return true;
  }

  /** Dust that never stops falling in; half of it streams from the Galaxy's own rim. */
  private drawDust(dt: number, calm: boolean, main: number, bright: number) {
    const home = Math.atan2(-this.at.dy, -this.at.dx) - ROLL;
    const pace = this.leaving ? 3 : 1 - 0.45 * this.hot;
    for (const d of this.dust) {
      if (!calm) d.u += dt * d.speed * pace;
      if (d.u >= 1) { d.u %= 1; d.a = Math.random() * TAU; }
      const start = d.stream ? home + (d.a / TAU - 0.5) * 0.7 : d.a;
      const p = fall(d.u, start, d.far), q = fall(Math.min(1, d.u + 0.03), start, d.far);
      const dx = q.x - p.x, dy = q.y - p.y, s = d.size / 32;
      d.sp.position.set(p.x, p.y);
      d.sp.rotation = Math.atan2(dy, dx);
      d.sp.scale.set(s * (1.3 + Math.hypot(dx, dy) * 7), s * 1.25);
      d.sp.tint = d.u > 0.6 ? bright : main;
      const behind = p.back && Math.hypot(p.x, p.y) < 1.02;
      d.sp.alpha = behind ? 0 : Math.min(1, d.u * 5) * Math.min(1, (1 - d.u) * 7);
    }
  }
}

/** Where dust is at `u` (0 far out, 1 swallowed): it spirals in and settles on the disc's plane. */
function fall(u: number, start: number, far: number) {
  const r = 1 + (DUST_FAR * far - 1) * Math.pow(1 - u, 1.35), a = start + 5.2 * Math.pow(u, 2.2);
  const flat = 1 + (TILT - 1) * Math.min(1, u * 1.7);
  return { x: Math.cos(a) * r, y: Math.sin(a) * r * flat, back: Math.sin(a) < 0 };
}

/** The dark centre: the disc passes in front of its lower half, so the black stops at the disc's inner edge. */
function shadowShape(): number[] {
  const n = 28, inner = 1.15, pts: number[] = [];
  for (let i = 0; i <= n; i++) { const a = Math.PI * (1 + i / n); pts.push(Math.cos(a), Math.sin(a)); }
  for (let i = 0; i <= n; i++) {
    const x = 1 - (i / n) * 2;
    pts.push(x, Math.min(Math.sqrt(1 - x * x), TILT * inner * Math.sqrt(1 - (x / inner) ** 2)));
  }
  return pts;
}

function add(tex: Texture): Sprite {
  const s = new Sprite(tex);
  s.anchor.set(0.5);
  s.blendMode = "add";
  return s;
}
function mix(a: number, b: number, t: number): number {
  const ch = (s: number) => Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t) << s;
  return ch(16) | ch(8) | ch(0);
}

/** Drawn once and shared by every hole. */
function canvasTex(size: number, paint: (g: CanvasRenderingContext2D) => void): () => Texture {
  let tex: Texture | null = null;
  return () => {
    // A Scene that was destroyed takes its textures along: draw again for the next one.
    if (tex && !tex.destroyed) return tex;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d");
    if (g) { g.translate(size / 2, size / 2); g.strokeStyle = "#fff"; paint(g); }
    return (tex = Texture.from(c));
  };
}
/** The disc from above: hundreds of short arcs, brighter toward the middle. */
const discTex = canvasTex(256, (g) => {
  for (let i = 0; i < 520; i++) {
    const q = Math.pow(Math.random(), 1.5), r = 44 + q * 80, a = Math.random() * TAU;
    g.lineWidth = 0.8 + Math.random() * 2.2;
    g.globalAlpha = 0.42 * Math.pow(1 - q, 1.3) * (0.45 + 0.55 * Math.sin(a + r * 0.045) ** 2);
    g.beginPath();
    g.arc(0, 0, r, a, a + 0.35 + Math.random() * 1.1);
    g.stroke();
  }
});
/** Light bent around the dark centre: a soft ring, stronger on top. */
const archTex = canvasTex(128, (g) => {
  g.lineWidth = 2.4;
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * TAU, up = 0.35 + 0.65 * Math.max(0, -Math.sin(a + 0.08));
    for (let w = 0; w < 9; w++) {
      g.globalAlpha = 0.6 * up * Math.pow(1 - w / 9, 1.6);
      g.beginPath();
      g.arc(0, 0, 38 + w * 2.2, a, a + TAU / 40);
      g.stroke();
    }
  }
});
