import { PendingButton } from "@/components/ui/PendingButton";
import { Alert } from "@/packages/brand/react/Notice";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { getRun } from "@/lib/automations/engine/runs";
import { resendsOf } from "@/lib/automations/view/list";
import { formatRelativeTime } from "@codefox/shared/format/index.ts";
import { Card } from "@/packages/brand/react/controls";
import { PageHead } from "@/components/shell/PageHead";
import { RunSteps, StateChip } from "@/components/automations/Parts";
import { noticeText, runTook, triggerWords } from "@/lib/ui/automations";
import { cancelRunAction, rerunAction, resendAction } from "../../actions";
import { ServerForm } from "@/components/ui/ServerForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Automation run" };

const RESENDABLE = new Set(["send_email", "notify"]);

/** A run on a record the reader can't read is a 404, and steps on hidden records are redacted (runs.ts getRun). */
export default async function RunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const actor = await requirePageActor(`/automations/runs/${id}`);
  const data = await withReadSnapshot(async (tx) => {
    try { return { run: await getRun(tx, actor, id), resends: await resendsOf(tx, actor, id) }; }
    catch (e) { if (isDomainError(e) && e.code === "not_found") return null; throw e; }
  });
  if (!data) notFound();
  const { run, resends } = data;
  const admin = capabilitiesOf(actor).has("config.approve");
  const notice = noticeText(typeof sp.notice === "string" ? sp.notice : undefined);
  const lastResend = (effectId: string) => [...resends].reverse().find((r) => r.effectId === effectId);
  const kindOf = new Map(run.nodes.flatMap((n) => (n.effect ? [[n.effect.id, n.kind] as const] : [])));
  const guaranteeOf = new Map(run.nodes.flatMap((n) => (n.effect ? [[n.effect.id, n.effect.guarantee] as const] : [])));
  return (
    <div className="wl-page">
      <PageHead back={{ href: `/automations/${run.automationKey}?tab=runs`, label: run.automationName }} eyebrow="Run"
        title={run.automationName}
        actions={admin ? (
          <div className="wl-row">
            {(run.state === "failed" || run.state === "cancelled") && (["original", "current"] as const).map((c) => (
              <ServerForm key={c} action={rerunAction}><input type="hidden" name="run" value={run.id} /><input type="hidden" name="choice" value={c} />
                <PendingButton className={c === "current" ? "fx-btn fx-btn-primary" : "fx-btn"}>Re-run on the {c} version</PendingButton></ServerForm>
            ))}
            {(run.state === "running" || run.state === "waiting") && (
              <ServerForm action={cancelRunAction}><input type="hidden" name="run" value={run.id} /><PendingButton className="fx-btn fx-btn-danger">Cancel run</PendingButton></ServerForm>
            )}
          </div>
        ) : undefined}>
        <dl className="sx-facts">
          <div><dt>State</dt><dd><StateChip state={run.state} /></dd></div>
          <div><dt>Started</dt><dd title={run.startedAt.toLocaleString("en-GB")}>{formatRelativeTime(run.startedAt)}</dd></div>
          {runTook(run.startedAt, run.finishedAt) && <div><dt>Took</dt><dd>{runTook(run.startedAt, run.finishedAt)}</dd></div>}
          <div><dt>When</dt><dd>{triggerWords(run.triggerKind)}</dd></div>
          <div><dt>Version</dt><dd>{run.version}</dd></div>
          {run.depth > 0 && <div><dt>Caused by</dt><dd>another automation (depth {run.depth})</dd></div>}
          {run.rerunOf && <div><dt>Re-run of</dt><dd><Link href={`/automations/runs/${run.rerunOf}`}>an earlier run</Link>, on the {run.rerunChoice} version</dd></div>}
          {run.recordId && <div><dt>Record</dt><dd><Link href={`/records/${run.recordId}`}>Open the record</Link></dd></div>}
        </dl>
      </PageHead>
      {notice && <Alert tone="info">{notice}</Alert>}
      {run.error && <Alert tone="danger" live="assertive"><strong>It failed:</strong> {run.error.message}</Alert>}
      <Card className="wl-auto-card" title="Steps" subtitle="Local changes happen exactly once. A step that talks to the outside says what it guarantees; one that may not have happened is never retried on its own.">
        <RunSteps nodes={run.nodes} resend={(effectId) => {
          const last = lastResend(effectId);
          if (last) return <span className="wl-muted">resend {last.state}</span>;
          if (!RESENDABLE.has(kindOf.get(effectId) ?? "") || guaranteeOf.get(effectId) !== "at_most_once_uncertain") return <span className="wl-muted">check by hand</span>;
          return <ServerForm action={resendAction}><input type="hidden" name="effect" value={effectId} /><PendingButton className="fx-btn fx-btn-sm">Resend</PendingButton></ServerForm>;
        }} />
      </Card>
      {resends.length > 0 && (
        <Card className="wl-auto-card" title="Resends">
          <ul className="wl-list">{resends.map((r, i) => <li key={i} className="wl-list-item"><StateChip state={r.state} /> <span className="wl-muted">{formatRelativeTime(r.at)}</span></li>)}</ul>
        </Card>
      )}
    </div>
  );
}
