import { useEffect, useState } from "react";
import { flowOf, insightOf, numberOf, visibleStages } from "@solaria/universe";
import type { Insight, Pipeline, StageState } from "@solaria/universe";
import { duration } from "./format.ts";
import { S } from "./strings.ts";

/** Room on the card: stage rows shared by all pipelines shown, and how many pipelines. */
const ROWS = 8;
const RUNS = 3;

const unfinished = (p: Pipeline) => p.state === "running" || p.state === "waiting";
/** Failed first, then unfinished: what gets cut from a long list is what went fine. */
const urgency = (p: Pipeline) => (p.state === "failed" ? 0 : unfinished(p) ? 1 : 2);

/** The Pipelines of an open card: status, stages and, unless it is closed, where the pull request stands. */
export function PipelineCard({ pipelines, draft, closed }: { pipelines: Pipeline[]; draft: boolean; closed: boolean }) {
  const now = useTick(pipelines.some(unfinished));
  const shown = pipelines.length > RUNS ? [...pipelines].sort((a, b) => urgency(a) - urgency(b)).slice(0, RUNS) : pipelines;
  const rows = Math.max(2, Math.floor(ROWS / shown.length));
  const manyPrs = new Set(pipelines.map((p) => p.pr)).size > 1;
  return (
    <div className="ci">
      {shown.map((p) => (
        <Run key={`${p.pr} ${p.key}`} pipeline={p} insight={insightOf(p, now)} rows={rows} heading={manyPrs ? S.pipeline.workflow(p.name, numberOf(p.pr)) : p.name} />
      ))}
      {pipelines.length > shown.length && <span className="ci-note">{S.pipeline.moreRuns(pipelines.length - shown.length)}</span>}
      {!closed && <ol className="ci-flow" aria-label={S.pipeline.flowAria}>
        {flowOf(draft, pipelines).map((s) => (
          <li key={s.id} className={`is-${s.state}`} aria-current={s.state === "now" ? "step" : undefined}>
            {(s.state === "done" || s.state === "failed") && <Icon state={s.state === "done" ? "passed" : "failed"} />}
            {S.pipeline.flow[s.id]}
            <span className="sr-only">: {S.pipeline.flowState[s.state]}</span>
          </li>
        ))}
      </ol>}
    </div>
  );
}

function Run({ pipeline: p, insight: i, rows, heading }: { pipeline: Pipeline; insight: Insight; rows: number; heading: string }) {
  const P = S.pipeline;
  const took = duration(i.elapsedMs);
  const status =
    i.status === "waiting" ? P.waiting
    : i.status === "passed" ? P.passed(took)
    : i.status === "failed" ? P.failed(took)
    : i.status === "skipped" ? P.skipped
    : P.running(took);
  const usual =
    !p.usualMs || i.status === "skipped" ? null
    : i.leftMs !== null ? P.usualLeft(duration(p.usualMs), duration(i.leftMs))
    : i.deltaMs !== null && Math.abs(i.deltaMs) >= 1000 ? (i.deltaMs < 0 ? P.faster(duration(-i.deltaMs)) : P.slower(duration(i.deltaMs)))
    : P.usual(duration(p.usualMs));
  const list = visibleStages(i.stages, rows);
  const failed = i.status === "failed" && i.current?.url ? i.current.url : null;
  return (
    <section className="ci-run">
      <span className="ci-name" title={heading}>{heading}</span>
      <span className={`ci-status is-${i.status}`}>{status}</span>
      {usual && <span className="ci-note">{usual}</span>}
      {i.status === "slow" && <span className="ci-slow">{P.slowNotice}</span>}
      <ul className="ci-stages">
        {list.shown.map((s, n) => (
          <li key={`${n}-${s.name}`} className={`is-${s.state}`}>
            <Icon state={s.state} />
            <span className="sr-only">{P.stageState[s.state]}: </span>
            <span className="ci-stage" title={s.name}>{s.name}</span>
            <span className="ci-time">{s.elapsedMs === null ? "" : duration(s.elapsedMs)}</span>
            {s.step && (s.state === "running" || s.state === "failed") && <span className="ci-step">{P.step(s.step.number, s.step.total, s.step.name)}</span>}
          </li>
        ))}
      </ul>
      {list.hidden > 0 && <span className="ci-note">{P.more(list.hidden)}</span>}
      <a href={failed ?? p.url} target="_blank" rel="noopener">{failed ? P.openStage : P.openRun}</a>
    </section>
  );
}

/** A different shape for each state, so colour is never the only cue. */
const ICON: Record<StageState, string> = {
  waiting: "M6 2.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7",
  running: "M6 1.5A4.5 4.5 0 1 1 1.5 6",
  passed: "M2 6.5l2.6 2.5L10 3",
  failed: "M3 3l6 6M9 3l-6 6",
  skipped: "M2.5 6h7",
};
function Icon({ state }: { state: StageState }) {
  return (
    <svg className={`ci-icon is-${state}`} viewBox="0 0 12 12" aria-hidden="true">
      <path d={ICON[state]} />
    </svg>
  );
}

/** The clock, ticking each second only while something is still going. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
