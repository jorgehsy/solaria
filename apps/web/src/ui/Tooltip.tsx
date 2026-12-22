import { forwardRef } from "react";
import type { Pipeline } from "@solaria/universe";
import type { TipInfo } from "../scene/Scene.ts";
import { PipelineCard } from "./PipelineCard.tsx";
import { S } from "./strings.ts";

/** Planet state to its copy-deck key. */
const STATE_KEY = { todo: "todo", doing: "draftPr", blocked: "blocked", review: "inReview", done: "done" } as const;

/** The hover card. The Scene positions it each frame; this only renders its content. */
export const Tooltip = forwardRef<HTMLDivElement, { tip: TipInfo | null; pipelines: Pipeline[] }>(function Tooltip({ tip, pipelines }, ref) {
  // Looked up from the live list, so an open card updates by itself.
  const runs = tip && tip.kind !== "sun" ? pipelines.filter((p) => tip.prs.includes(p.pr)).sort((a, b) => a.pr.localeCompare(b.pr) || a.name.localeCompare(b.name)) : [];
  // A blocked issue's pull request is a draft too: a ready one reads as In review.
  const closed = tip?.kind === "pr" && !tip.open;
  const draft = tip?.kind === "pr" ? tip.draft : tip?.kind === "issue" && (tip.state === "doing" || tip.state === "blocked");
  const cls = `tip${tip ? " on" : ""}${tip?.touch ? " touch" : ""}${runs.length ? " has-ci" : ""}`;
  return (
    <div className={cls} ref={ref} role="tooltip">
      {tip && (
        <>
          <span className="tip-ref">
            {tip.repo} <b>#{tip.number}</b>
            {tip.kind === "issue" && tip.mapTitle ? ` · ${tip.mapTitle}` : ""}
          </span>
          <span className="tip-title">{tip.title}</span>
          {tip.kind === "issue" && tip.outsideBlockers.map((r) => <span key={r} className="tip-outside">{S.tip.outsideBlocker(r)}</span>)}
          {runs.length > 0 && <PipelineCard key={`${tip.repo}#${tip.number}`} pipelines={runs} draft={draft} closed={closed} />}
          <span className="tip-foot">
            {tip.kind === "sun" ? (
              <span className="chip"><span className="g g-sun" aria-hidden="true" />{S.tip.sunChip(tip.done, tip.total)}</span>
            ) : tip.kind === "pr" ? (
              <span className="chip">
                <span className={`g g-${closed ? "todo" : tip.draft ? "doing" : "review"}`} aria-hidden="true" />
                {closed ? S.state.prClosed : tip.draft ? S.state.draftPr : S.state.inReview}
              </span>
            ) : (
              <span className="chip">
                <span className={`g g-${tip.state === "done" ? "todo" : tip.state}`} aria-hidden="true" />
                {S.state[STATE_KEY[tip.state]]}
                {tip.assignees.length ? ` ${S.tip.planetAssigned(tip.assignees.join(", "))}` : ""}
                {tip.external && <span className="tip-tag">{S.tip.external}</span>}
              </span>
            )}
            <a href={tip.url} target="_blank" rel="noopener">{S.tip.openOnGithub}</a>
          </span>
        </>
      )}
    </div>
  );
});
