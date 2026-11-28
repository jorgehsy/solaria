import { useEffect, useMemo, useRef, useState } from "react";
import type { TimelineEntry } from "../live/controller.ts";
import { TIMELINE_WINDOW } from "../live/controller.ts";
import { S } from "./strings.ts";
import { eventColor, eventText, logAgo, statusAgo } from "./format.ts";

interface Props {
  timeline: TimelineEntry[];
  replay: { id: string; at: number } | null;
  onReplay: (id: string) => void;
  onBack: () => void;
}

/** Markers closer than this (share of the line) merge into one, with a count. */
const MERGE = 0.018;
/** Rows on a marker's card before "+N more". */
const CARD_ROWS = 5;
/** The card stays this long after the pointer leaves, so it can travel onto it. */
const CLOSE_MS = 250;

export interface Cluster {
  /** Position on the line, 0 (3 hours ago) to 1 (now). */
  x: number;
  /** Newest first. */
  entries: TimelineEntry[];
}

/** Group the entries into markers along the line: neighbours closer than `merge` share one. */
export function clusters(timeline: readonly TimelineEntry[], now: number, merge = MERGE): Cluster[] {
  const out: Cluster[] = [];
  let cur: { xs: number[]; entries: TimelineEntry[] } | null = null;
  for (const e of timeline) {
    const x = Math.min(1, Math.max(0, 1 - (now - e.at) / TIMELINE_WINDOW));
    if (cur && x - (cur.xs[cur.xs.length - 1] ?? x) <= merge) { cur.xs.push(x); cur.entries.push(e); continue; }
    if (cur) out.push(done(cur));
    cur = { xs: [x], entries: [e] };
  }
  if (cur) out.push(done(cur));
  return out;
  function done(c: { xs: number[]; entries: TimelineEntry[] }): Cluster {
    return { x: c.xs.reduce((a, b) => a + b, 0) / c.xs.length, entries: c.entries.slice().reverse() };
  }
}

/** The last 3 hours, top centre: a marker per event; hover shows it, a click replays it. */
export function Timeline({ timeline, replay, onReplay, onBack }: Props) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  // A new event moves the clock on at once, so its marker lands at "now".
  const now = Math.max(tick, timeline[timeline.length - 1]?.at ?? 0);
  const groups = useMemo(() => clusters(timeline, now), [timeline, now]);
  const [open, setOpen] = useState<number | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const show = (i: number) => { clearTimeout(closeTimer.current); setOpen(i); };
  const hide = () => { clearTimeout(closeTimer.current); closeTimer.current = setTimeout(() => setOpen(null), CLOSE_MS); };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const playX = replay ? Math.min(1, Math.max(0, 1 - (now - replay.at) / TIMELINE_WINDOW)) : null;

  return (
    <section className="timeline" aria-label={S.timeline.aria} data-chrome>
      <div className="tl-track">
        <span className="tl-line" aria-hidden="true" />
        {[3, 2, 1].map((h) => (
          <span key={h} className={h === 3 ? "tl-tick tl-first" : "tl-tick"} style={{ left: `${((3 - h) / 3) * 100}%` }} aria-hidden="true">{S.timeline.hoursAgo(h)}</span>
        ))}
        <span className="tl-tick tl-now" aria-hidden="true">{S.timeline.now}</span>
        {!groups.length && <span className="tl-empty">{S.timeline.empty}</span>}
        {playX !== null && <span className="tl-head" style={{ left: `${playX * 100}%` }} aria-hidden="true" />}
        {groups.map((g, i) => {
          const top = g.entries[0];
          if (!top) return null;
          const { tag, text } = eventText(top.ev);
          const color = `var(${eventColor(top.ev)})`;
          const active = !!replay && g.entries.some((e) => e.id === replay.id);
          const side = g.x < 0.2 ? "l" : g.x > 0.8 ? "r" : "c";
          return (
            <div
              key={top.id}
              className={`tl-mark${active ? " on" : ""}`}
              style={{ left: `${g.x * 100}%` }}
              onPointerEnter={(ev) => ev.pointerType !== "touch" && show(i)}
              onPointerLeave={(ev) => ev.pointerType !== "touch" && hide()}
            >
              <button
                type="button"
                className="tl-dot"
                style={{ color }}
                aria-label={S.timeline.markerAria(`${tag}: ${text}`, statusAgo(top.at, now))}
                onClick={() => { setOpen(null); onReplay(top.id); }}
                onFocus={() => show(i)}
                onBlur={hide}
              >
                {g.entries.length > 1 && <span className="tl-count">{g.entries.length}</span>}
              </button>
              {open === i && (
                <div className={`tl-card tl-card-${side}`} onPointerEnter={() => show(i)} onPointerLeave={hide}>
                  <ol>
                    {g.entries.slice(0, CARD_ROWS).map((e) => {
                      const t = eventText(e.ev);
                      return (
                        <li key={e.id}>
                          <button type="button" tabIndex={-1} onClick={() => { setOpen(null); onReplay(e.id); }}>
                            <span className="pip" style={{ background: `var(${eventColor(e.ev)})`, color: `var(${eventColor(e.ev)})` }} aria-hidden="true" />
                            <span className="tag">{t.tag}</span>
                            <span className="txt">{t.text}</span>
                            <span className="when">{` · ${e.ev.repo} · ${logAgo(e.at, now)}`}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {g.entries.length > CARD_ROWS && <p className="tl-more">{S.timeline.more(g.entries.length - CARD_ROWS)}</p>}
                  <p className="tl-hint">{S.timeline.replayHint}</p>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {replay && (
        <div className="tl-replay" role="status">
          <span>{S.timeline.replaying(statusAgo(replay.at, now))}</span>
          <button type="button" title={S.timeline.backTitle} onClick={onBack}>{S.timeline.back}</button>
        </div>
      )}
    </section>
  );
}
