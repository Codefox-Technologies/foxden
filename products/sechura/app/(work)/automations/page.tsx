import { PendingButton } from "@/components/ui/PendingButton";
import Link from "next/link";
import { Repeat, Zap } from "lucide-react";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { withReadSnapshot } from "@/lib/db/tx";
import { listAutomations, needsAttention } from "@/lib/automations/view/list";
import { listRecurrenceRulesFor } from "@/lib/cfg/read";
import { repeatWords } from "@/lib/ui/repeat";
import { LifecycleButton } from "../settings/ConfigForm";
import { formatDate, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { changesWaitingOn } from "@/lib/changesets/proposals";
import { PageHead } from "@/components/shell/PageHead";
import { AutomationChip } from "@/components/automations/Parts";
import { RecipeGallery } from "@/components/automations/RecipeGallery";
import { actionLabel } from "@/lib/ui/automations";
import { ICON_SM } from "@/components/ui/icons";
import { resendAction } from "./actions";
import { ServerForm } from "@/components/ui/ServerForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Automations" };

export default async function AutomationsPage() {
  const actor = await requirePageActor("/automations");
  const [items, attention, waiting] = await withReadSnapshot(async (tx) => [await listAutomations(tx, actor), await needsAttention(tx, actor, { limit: 20 }), await changesWaitingOn(tx, actor)] as const);
  const canPropose = capabilitiesOf(actor).has("config.propose");
  const repeats = canPropose ? await withReadSnapshot((tx) => listRecurrenceRulesFor(tx, actor, { includeArchived: true })) : [];
  return (
    <div className="wl-page sx-autos">
      <PageHead title="Automations" description="When something happens, do something."
        actions={canPropose ? <Link className="fx-btn fx-btn-primary" href="/automations/new">New automation</Link> : undefined} />
      {waiting.length > 0 && (
        <Alert tone="info">{waiting.length === 1 ? "A change is" : `${waiting.length} changes are`} waiting for your approval. An automation in it starts once you approve. <Link href="/settings/changes">Review</Link></Alert>
      )}
      {attention.length > 0 && (
        <section className="sx-pane" data-band="breached" aria-labelledby="auto-attention">
          <header className="sx-pane-head">
            <h2 id="auto-attention" className="sx-pane-title">Needs attention</h2><span className="sx-pane-count">{attention.length}</span>
          </header>
          <p className="sx-pane-note">These steps may or may not have happened: the worker stopped while they were being sent.</p>
          <ul className="sx-rows">
            {attention.map((a) => (
              <li key={a.effectId} className="sx-row">
                <span className="sx-row-main">
                  <Link href={`/automations/runs/${a.runId}`} className="sx-row-title sx-row-link">{actionLabel(a.actionKind)} · {a.automationName}</Link>
                  <span className="sx-row-meta">{formatRelativeTime(a.at)}{a.resend ? ` · resend ${a.resend}` : ""}</span>
                </span>
                <span className="sx-row-side">
                  {a.resendable && a.resend !== "pending" && a.resend !== "sending" && a.resend !== "sent" && (
                    <ServerForm action={resendAction}><input type="hidden" name="effect" value={a.effectId} /><PendingButton className="fx-btn fx-btn-sm">Resend</PendingButton></ServerForm>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {items.length === 0 ? (
        <EmptyState title="No automations yet" hint="An automation acts on a board's records: when one changes, on a date, on a schedule, or when a webhook or email arrives." />
      ) : (
        <div className="fx-table-wrap sx-table">
          <table className="fx-table fx-table-stack" aria-label="Automations">
            <thead><tr><th scope="col">Name</th><th scope="col">When</th><th scope="col">Records</th><th scope="col">State</th><th scope="col">Recent runs</th></tr></thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td>
                    <span className="sx-auto-name">
                      <span className="sx-auto-icon" data-state={a.state} aria-hidden><Zap {...ICON_SM} /></span>
                      <Link href={`/automations/${a.key}`} className="sx-cell-link">{a.name}</Link>
                    </span>
                    {a.problem && <p className="sx-row-meta">{a.problem}</p>}
                  </td>
                  <td className="sx-cell-muted">{a.trigger}</td>
                  <td data-label="Records">{a.typeName}</td>
                  <td data-label="State"><AutomationChip state={a.state} /></td>
                  <td data-label="Recent runs">
                    <span className="sx-runs">
                      <span className="sx-runs-part" data-tone="good">{a.recent.succeeded} done</span>
                      {a.recent.failed ? <span className="sx-runs-part" data-tone="bad">{a.recent.failed} failed</span> : null}
                      {a.recent.waiting ? <span className="sx-runs-part" data-tone="wait">{a.recent.waiting} waiting</span> : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {repeats.length > 0 && (
        <section className="sx-pane" aria-labelledby="auto-repeats">
          <header className="sx-pane-head"><h2 id="auto-repeats" className="sx-pane-title">Repeating records</h2><span className="sx-pane-count">{repeats.length}</span></header>
          <ul className="sx-rows">
            {repeats.map((r) => (
              <li key={r.id} className="sx-row" data-lead="">
                <span className="sx-row-icon" aria-hidden><Repeat {...ICON_SM} /></span>
                <span className="sx-row-main">
                  {r.source ? <Link className="sx-row-title sx-row-link" href={`/records/${r.source.id}`}>{r.name}</Link> : <span className="sx-row-title">{r.name}</span>}
                  <span className="sx-row-meta">{repeatWords(r.rrule)}{r.create ? `, on ${r.create.board}` : ""}{r.lead.amount ? `, ${r.lead.amount} ${r.lead.unit.replace("_", " ")} ahead` : ""}</span>
                </span>
                <span className="sx-row-side">
                  <span className="sx-due">{!r.active ? "Stopped" : r.nextOccurrence ? `Next ${formatDate(r.nextOccurrence)}` : "Finished"}</span>
                  {r.key && <LifecycleButton op={r.active ? "archive_recurrence_rule" : "restore_recurrence_rule"} keyName={r.key} label={r.active ? "Stop" : "Restart from now"} />}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {canPropose && <RecipeGallery limit={items.length ? 4 : undefined} />}
    </div>
  );
}
