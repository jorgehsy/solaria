import { existsSync } from "node:fs";
import path from "node:path";
import express from "express";
import { SSE_FRESH, SSE_PIPELINES, SSE_SNAPSHOT } from "@solaria/contract";
import type { History, Pipeline, Pipelines, ServerSnapshot, UniverseData } from "@solaria/contract";

/** What the live stream needs from the poller. */
export interface LiveFeed {
  subscribe(fn: (e: { kind: "snapshot"; snapshot: ServerSnapshot } | { kind: "fresh"; checkedAt: number; pollMs: number }) => void): () => void;
  /** A browser connected; returns the function to call when it leaves. */
  addWatcher(): () => void;
}

/** What the live stream needs from the pipeline reader. */
export interface PipelineFeed {
  current(): Pipeline[];
  subscribe(fn: (pipelines: Pipeline[]) => void): () => void;
  addWatcher(): () => void;
}

export interface AppOptions {
  /** The latest snapshot (demo, or the live picture). */
  snapshot: () => ServerSnapshot;
  /** Live mode: the poller behind the SSE stream. Demo mode has none. */
  feed?: LiveFeed;
  /** Live mode: the Universes that changed in the last 3 hours, oldest first (the timeline after a reload). */
  history?: () => UniverseData[];
  /** Live mode: the pipeline reader (ADR 0007). Demo mode has none. */
  pipelines?: PipelineFeed;
  /** The built web app to serve, if any (`pnpm start`). In `pnpm dev` Vite serves it instead. */
  webDist?: string;
  /** SSE keep-alive comment interval. */
  heartbeatMs?: number;
}

export function createApp(opts: AppOptions): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.get("/api/snapshot", (_req, res) => {
    res.json(opts.snapshot());
  });
  app.get("/api/history", (_req, res) => {
    const body: History = { universes: opts.history?.() ?? [] };
    res.json(body);
  });

  app.get("/api/pipelines", (_req, res) => {
    const body: Pipelines = { pipelines: opts.pipelines?.current() ?? [] };
    res.json(body);
  });

  // One stream carries the live picture (ADR 0003): the full snapshot on connect and on every
  // change, a small "still fresh" note otherwise. Open connections tell the poller someone watches.
  app.get("/api/events", (req, res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send(SSE_SNAPSHOT, opts.snapshot());
    const unsubscribe = opts.feed?.subscribe((e) => {
      if (e.kind === "snapshot") send(SSE_SNAPSHOT, e.snapshot);
      else send(SSE_FRESH, { checkedAt: e.checkedAt, pollMs: e.pollMs });
    });
    const leave = opts.feed?.addWatcher();
    // Pipelines change faster than the snapshot, so they travel in their own event (ADR 0007).
    const sendPipelines = (pipelines: Pipeline[]) => send(SSE_PIPELINES, { pipelines } satisfies Pipelines);
    if (opts.pipelines) sendPipelines(opts.pipelines.current());
    const unsubscribePipelines = opts.pipelines?.subscribe(sendPipelines);
    const leavePipelines = opts.pipelines?.addWatcher();
    const beat = setInterval(() => res.write(": keep-alive\n\n"), opts.heartbeatMs ?? 25_000);
    req.on("close", () => {
      clearInterval(beat);
      unsubscribe?.();
      leave?.();
      unsubscribePipelines?.();
      leavePipelines?.();
    });
  });

  const dist = opts.webDist;
  if (dist && existsSync(path.join(dist, "index.html"))) {
    app.use(express.static(dist));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
  }
  return app;
}
