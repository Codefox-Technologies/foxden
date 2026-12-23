import Link from "next/link";
import { Alert } from "@/packages/brand/react/Notice";
import type { AutomationReview } from "@/lib/automations/view/review";
import { AiMark } from "./AiFlow";
import { Diff, Flows, Pins, Sentence } from "./Parts";

const OP_TITLE: Record<string, string> = {
  create_automation: "New automation", update_automation: "Change", archive_automation: "Archive", restore_automation: "Restore", cancel_automation_runs: "Cancel runs",
};

/** Automations on private boards that keep the policy version their board's owner approved. */
export type PinnedPolicy = { key: string; automations: Array<{ automation: string; version: number; boards: string[] }> };

export function ProposalReview({ reviews, pinned }: { reviews: AutomationReview[]; pinned: PinnedPolicy[] }) {
  return (
    <>
      {reviews.map((r, i) => <OneReview key={i} r={r} />)}
      {pinned.map((x) => x.automations.length > 0 && (
        <section key={x.key} aria-label={`Policy ${x.key}`}>
          <h4 className="wl-auto-section-head">Private boards keep their version of {x.key} until their owner approves a new version of the automation</h4>
          <ul className="wl-auto-flows">{x.automations.map((a) => <li key={a.automation} className="wl-auto-flow" data-cross="true"><span><Link href={`/automations/${a.automation}`}>{a.automation}</Link> stays on version {a.version} on {a.boards.join(", ")}</span></li>)}</ul>
        </section>
      ))}
    </>
  );
}

function OneReview({ r }: { r: AutomationReview }) {
  const shown = r.after ?? r.before;
  return (
    <section className="wl-auto-stack" aria-label={`${OP_TITLE[r.op] ?? r.op}: ${r.name}`}>
      <h4 className="sx-review-head"><span className="sx-review-op">{OP_TITLE[r.op] ?? r.op}:</span> {r.name}</h4>
      {r.error && <Alert tone="danger" live="assertive"><strong>This won&apos;t publish:</strong> {r.error}</Alert>}
      {r.after && r.before ? <Diff diff={r.diff} /> : shown && <Sentence d={shown} />}
      <p>Acts on {r.typeName} records on {r.scope.boards.join(", ") || "no board you can see"}.
        {(r.targets.boards.length > 0 || r.targets.hidden > 0) && ` Also granted: ${[...r.targets.boards, ...(r.targets.hidden ? [`${r.targets.hidden} board${r.targets.hidden === 1 ? "" : "s"} you can't see`] : [])].join(", ")}.`}</p>
      <h5 className="wl-auto-section-head">Where its information goes</h5>
      <Flows flows={r.flows} externalSend={r.ai?.externalSend ?? null} />
      <Pins pins={r.pins} />
      {r.ai && (
        <Alert tone="info" role="note" live="off">
          <AiMark /> Approving sends what each AI step reads to <strong>{r.ai.destination}</strong>. Answers come back as data: written where the step says, never run as configuration.
          {r.ai.sendsAiText && ` A later email or webhook here carries AI text. It goes only once a manager allows it on the automation's page${r.ai.externalSend ? " (allowed now)" : ""}.`}
        </Alert>
      )}
      {r.liveRuns.length > 0 && <p className="wl-muted">Runs still going finish on the version they started with: {r.liveRuns.map((x) => `version ${x.version}, ${x.running} running and ${x.waiting} waiting`).join("; ")}.</p>}
    </section>
  );
}
