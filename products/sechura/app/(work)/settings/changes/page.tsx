import { SettingsPage } from "@/components/config/SettingsPage";
import { requirePageActor } from "@/lib/auth/page";
import { aiRecomputeText, listProposals, listRevisions } from "@/lib/changesets/proposals";
import { applyAction, approveAction, rebaseAction, rollbackAction, withdrawAction } from "../actions";
import { withReadSnapshot } from "@/lib/db/tx";
import { policyPinsFor, reviewProposalAutomations } from "@/lib/automations/view/review";
import { ProposalReview } from "@/components/automations/ProposalReview";
import { noticeText } from "@/lib/ui/automations";
import { WandSparkles } from "lucide-react";
import { DraftedFrom } from "@/components/config/DraftedFrom";
import { ICON_SM } from "@/components/ui/icons";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { Chip } from "@/packages/brand/react/controls";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { logError } from "@/lib/ops/log";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

const RISK_COLOUR: Record<string, string> = { additive_safe: "moss", behavioural: "sky", destructive: "rose" };
const RISK_LABEL: Record<string, string> = { additive_safe: "Additive", behavioural: "Behavioural", destructive: "Destructive" };
const CHANNEL_LABEL: Record<string, string> = { ui: "In the app", api_key: "API key", oauth: "Connected app", suite: "Codefox suite", agent: "Agent", automation: "Automation", scim: "Directory", internal: "System" };

export const dynamic = "force-dynamic";
export const metadata = { title: "Changes" };

export default async function ChangesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/settings/changes");
  const [proposals, revisions] = await Promise.all([listProposals(actor), listRevisions(actor).catch((e) => { logError("[config] revision history unreadable", e); return null; })]);
  const open = proposals.filter((p) => p.status === "open");
  const reviews = await withReadSnapshot(async (tx) => {
    const out = new Map<string, Parameters<typeof ProposalReview>[0]>();
    for (const p of open) {
      const pinned = [];
      for (const o of p.operations) if (o.op === "update_approval_policy") pinned.push({ key: o.key, automations: await policyPinsFor(tx, actor, o.key) });
      out.set(p.id, { reviews: await reviewProposalAutomations(tx, actor, p), pinned });
    }
    return out;
  });
  const { notice: code } = await searchParams;
  const notice = noticeText(typeof code === "string" ? code : undefined);
  return (
    <SettingsPage className="sx-cfg" title="Changes" description="Changes to how this workspace works that wait for approval, and the ones already made.">
      {notice && <Alert tone="info">{notice}</Alert>}
      <section className="sx-cfg-section" aria-labelledby="cfg-open">
        <h2 id="cfg-open">Waiting for approval <small>{open.length}</small></h2>
        {!open.length && <EmptyState bare title="Nothing waiting" hint="A change someone proposes, from a board, a form here or an assistant, waits here for its approvals." />}
        {open.map((p) => (
          <article key={`${p.id}:${p.version}`} id={`proposal-${p.id}`} className="sx-proposal" data-origin={p.origin}>
            <div className="sx-proposal-head">
              <h3>{p.summary ?? `Proposal by ${p.proposer.name}`}</h3>
              {p.origin === "assistant" && <span className="sx-drafted"><WandSparkles {...ICON_SM} aria-hidden />Drafted by the assistant</span>}
              <Chip tone="quiet">v{p.version}</Chip>
              <span className="sx-pill" data-colour={RISK_COLOUR[p.risk] ?? "grey"}>{RISK_LABEL[p.risk] ?? p.risk.replace("_", " ")}</span>
              <Chip tone="quiet">{CHANNEL_LABEL[p.channel] ?? `via ${p.channel}`}</Chip>
            </div>
            {p.review.changes.length > 0 && <ul>{p.review.changes.map((c, i) => <li key={i}>{c.text}</li>)}</ul>}
            <ProposalReview {...reviews.get(p.id)!} />
            {p.origin === "assistant" && <DraftedFrom p={p} />}
            {p.review.aiRecompute && <Alert tone="info" role="note" live="off">{aiRecomputeText(p.review.aiRecompute)}</Alert>}
            {p.review.conversions.map(({ index, report: r }) => (
              <Alert key={index} tone="warning" role="note" live="off">
                Converting {r.objectType}.{r.field} ({r.from} → {r.to}): {r.records} records: {r.converted} convert, {r.lossy} lose detail,
                {" "}{r.failed} fail and are cleared{r.restored ? `, ${r.restored} restored` : ""}{r.keptLaterEdits ? `, ${r.keptLaterEdits} later edits kept` : ""}.
                {" "}Writes to {r.objectType} pause for about {Math.max(1, Math.round(r.expectedBlockingMs / 1000))} s.
                {r.uniqueCollisionCount > 0 && <strong> {r.uniqueCollisionCount} {r.uniqueCollisionCount === 1 ? "value" : "values"} would be shared by more than one record, so applying fails{r.uniqueCollisions.length > 0 ? `: ${r.uniqueCollisions.join(", ")}` : ""}.</strong>}
              </Alert>
            ))}
            <p className="sx-proposal-needs">Needs: {p.authorities.map((a) => <span key={a.label} className="sx-pill" data-colour={a.satisfied ? "moss" : "grey"}>{a.label}{a.satisfied ? " ✓" : ""}</span>)}</p>
            {p.lastError && <Alert tone="danger" live="assertive">Last attempt: {p.lastError.message}</Alert>}
            {p.stale && (
              <Alert tone="warning" role="note" live="off" action={(
                <ServerForm action={rebaseAction}>
                  <input type="hidden" name="id" value={p.id} />
                  <PendingButton className="fx-btn fx-btn-sm">Bring it up to date</PendingButton>
                </ServerForm>
              )}>The workspace changed after this was proposed. Bring it up to date to approve it.</Alert>
            )}
            {(p.youCan.approve || p.youCan.apply || p.proposer.id === actor.principal.id) && (
              <div className="sx-proposal-actions">
                {p.youCan.approve && (
                  <ServerForm action={approveAction}>
                    <input type="hidden" name="id" value={p.id} /><input type="hidden" name="version" value={p.version} /><input type="hidden" name="hash" value={p.hash} />
                    <PendingButton className="fx-btn fx-btn-sm">Approve</PendingButton>
                  </ServerForm>
                )}
                {p.youCan.apply && (
                  <ServerForm action={applyAction}>
                    <input type="hidden" name="id" value={p.id} /><input type="hidden" name="version" value={p.version} />
                    {p.review.requiresMaintenanceWindow && <>
                      <input type="hidden" name="windowMs" value={p.review.expectedBlockingMs} />
                      <label><input type="checkbox" name="window" required /> I accept that writes to these types stop for about {Math.round(p.review.expectedBlockingMs / 1000)} s: this is a maintenance window</label>
                    </>}
                    <PendingButton className="fx-btn fx-btn-primary fx-btn-sm">Apply</PendingButton>
                  </ServerForm>
                )}
                <ServerForm action={withdrawAction}><input type="hidden" name="id" value={p.id} /><PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">{p.proposer.id === actor.principal.id ? "Withdraw" : "Turn down"}</PendingButton></ServerForm>
              </div>
            )}
          </article>
        ))}
      </section>
      <section className="sx-pane sx-revisions" aria-labelledby="cfg-history">
        <header className="sx-pane-head"><h2 id="cfg-history" className="sx-pane-title">History</h2>{revisions && <span className="sx-pane-count">{revisions.length}</span>}</header>
        {!revisions ? (
          <EmptyState bare moment="error" headingLevel={3} title="The history didn't load" hint="Nothing is lost: what was applied still stands."
            action={<a className="fx-btn fx-btn-sm" href="/settings/changes">Try again</a>} />
        ) : revisions.length === 0 ? <EmptyState bare headingLevel={3} title="Nothing applied yet" hint="Each change that is applied is listed here, with a way to undo most of them." /> : (
          <ul className="sx-rows">
            {revisions.map((r) => (
              <li key={r.revision} className="sx-row" data-lead="">
                <span className="sx-due">Revision {r.revision}</span>
                <span className="sx-row-main">
                  <span className="sx-row-title">{r.what ?? `${r.changes} ${r.changes === 1 ? "change" : "changes"}`}</span>
                  <span className="sx-row-meta">{r.appliedBy} · {r.what && r.changes > 1 ? `${r.changes} changes · ` : ""}{CHANNEL_LABEL[r.channel] ?? r.channel} · <LocalTime at={r.appliedAt} zone={false} /></span>
                  {r.cantUndo && <span className="sx-row-meta">Can&apos;t be undone from here. {r.cantUndo}</span>}
                  {r.portal.length > 0 && (
                    <span className="sx-row-lines" aria-label="Client portal changes">{r.portal.map((line, i) => <span key={i}>{line}</span>)}</span>
                  )}
                </span>
                <span className="sx-row-side">
                  {!r.cantUndo && <ServerForm action={rollbackAction}>
                    <input type="hidden" name="revision" value={r.revision} />
                    <PendingButton className="fx-btn fx-btn-ghost fx-btn-sm">Propose undo</PendingButton>
                  </ServerForm>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </SettingsPage>
  );
}
