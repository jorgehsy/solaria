import { describe, expect, it } from "vitest";
import { emptyUniverse } from "@solaria/universe";
import type { TimelineEntry } from "../live/controller.ts";
import { TIMELINE_WINDOW } from "../live/controller.ts";
import { clusters } from "./Timeline.tsx";

const NOW = 1_700_000_000_000;
const u = emptyUniverse(["acme/web"]);
const entry = (id: string, ago: number): TimelineEntry => ({
  id, at: NOW - ago, before: u, after: u,
  ev: { type: "rift", repo: "acme/web", at: NOW - ago, url: "", issue: `acme/web#${id}` },
});

describe("timeline clusters", () => {
  it("places markers from 3 hours ago (0) to now (1)", () => {
    const g = clusters([entry("1", TIMELINE_WINDOW), entry("2", TIMELINE_WINDOW / 2), entry("3", 0)], NOW);
    expect(g.map((c) => c.x)).toEqual([0, 0.5, 1]);
  });

  it("merges close neighbours into one marker, newest first", () => {
    const g = clusters([entry("1", 60_000), entry("2", 30_000), entry("3", 0)], NOW);
    expect(g).toHaveLength(1);
    expect(g[0]!.entries.map((e) => e.id)).toEqual(["3", "2", "1"]);
  });
});
