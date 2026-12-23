import { PendingButton } from "@/components/ui/PendingButton";
import { Alert } from "@/packages/brand/react/Notice";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { listRuns } from "@/lib/automations/engine/runs";
import { getAutomation, type AutomationHead } from "@/lib/automations/view/list";
import { builderModel, type BuilderModel } from "@/lib/automations/view/builder";
import { scopeBoardsOf } from "@/lib/automations/view/visible";
import { AutomationBuilder } from "@/components/automations/AutomationBuilder";
import { reviewAutomation } from "@/lib/automations/view/review";
import { formatRelativeTime } from "@codefox/shared/format/index.ts";
import { Card } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { PageHead } from "@/components/shell/PageHead";
import { AutomationChip, Flows, Pins, Sentence, StateChip } from "@/components/automations/Parts";
import { draftParts, noticeText, triggerWords, type Draft } from "@/lib/ui/automations";
import { proposeOpAction, setAiExternalSendAction } from "../actions";
import { AiMark } from "@/components/automations/AiFlow";
import { ServerForm } from "@/components/ui/ServerForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Automation" };

/** An automation the reader can't see is a 404, like one that doesn't exist. */
export default async function AutomationPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { key } = await params;
  const sp = await searchParams;
  const changing = sp.change !== undefined;
  const actor = await requirePageActor(`/automations/${key}`);
  const data = await withReadSnapshot(async (tx) => {
    try {
      const a = await getAutomation(tx, actor, key);
      if (changing) {
        const model = await builderModel(tx, actor);
        const scope = await scopeBoardsOf(tx, a.id);
        return { a, form: { model, boards: model.boards.filter((b) => scope.includes(b.id)).map((b) => b.key) } };
      }
      return { a, review: await reviewAutomation(tx, actor, key), runs: await listRuns(tx, actor, { automationId: a.id, limit: 50 }) };
    } catch (e) { if (isDomainError(e) && e.code === "not_found") return null; throw e; }
  });
  if (!data) notFound();
  if (data.form) return <Change a={data.a} {...data.form} />;
  const { a, review, runs } = data;
  const canPropose = capabilitiesOf(actor).has("config.propose");
  // The external-send opt-in is an admin's, in the app (requireUiApproval decides; this only hides the button).
  const canOptIn = actor.channel === "ui" && actor.principal.role === "admin";
  const notice = noticeText(typeof sp.notice === "string" ? sp.notice : undefined);
  const op = (what: string, label: string) => (
    <ServerForm action={proposeOpAction}><input type="hidden" name="key" value={a.key} /><input type="hidden" name="what" value={what} />
      <PendingButton className="fx-btn">{label}</PendingButton></ServerForm>
  );
  return (
    <div className="wl-page">
      <PageHead back={{ href: "/automations", label: "Automations" }} eyebrow={review.typeName} title={a.name}
        actions={canPropose ? (
          <div className="wl-row">
            {a.state !== "archived" && <Link className="fx-btn fx-btn-primary" href={`/automations/${a.key}?change`}>{a.state === "off" ? "Check and start" : "Change"}</Link>}
            {a.state === "archived" ? op("restore", "Restore") : op("archive", "Archive")}
          </div>
        ) : undefined}>
        <AutomationChip state={a.state} />
      </PageHead>
      {notice && <Alert tone="info">{notice}</Alert>}
      {a.problem && <Alert tone="danger">{a.problem}</Alert>}
      <div className="wl-auto-cols">
        <div className="wl-auto-stack">
          <Card className="wl-auto-card" title="What it does">{review.before && <Sentence d={review.before} />}</Card>
          <Card className="wl-auto-card" title="Where its information goes" subtitle="Every value it carries from one audience to another, and everything it sends out of the workspace.">
            <Flows flows={review.flows} externalSend={review.ai?.externalSend ?? null} />
            <Pins pins={review.pins} />
          </Card>
        </div>
        <div className="wl-auto-stack">
          {review.ai && <AiCard keyName={a.key} ai={review.ai} canOptIn={canOptIn && a.state !== "archived"} />}
          <Card className="wl-auto-card" title="Acts on">
            <p>{review.scope.boards.join(", ") || "No board you can see"}</p>
            {review.targets.boards.length > 0 && <p>Also granted: {review.targets.boards.join(", ")}</p>}
            {review.liveRuns.length > 0 && <p className="wl-muted">{review.liveRuns.map((r) => `${r.running + r.waiting} live run${r.running + r.waiting === 1 ? "" : "s"} on version ${r.version}`).join(" · ")}</p>}
          </Card>
        </div>
      </div>
      <section className="wl-auto-stack" aria-labelledby="auto-runs">
        <h2 id="auto-runs" className="wl-auto-section-head">Runs</h2>
        {runs.length ? (
          <div className="fx-table-wrap sx-table">
            <table className="fx-table" aria-label="Runs">
              <thead><tr><th scope="col">Started</th><th scope="col">Version</th><th scope="col">Trigger</th><th scope="col">State</th><th scope="col">Record</th></tr></thead>
              <tbody>{runs.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/automations/runs/${r.id}`}>{formatRelativeTime(r.startedAt)}</Link></td>
                  <td>v{r.version}{r.rerunOf ? ` (re-run, ${r.rerunChoice})` : ""}</td>
                  <td className="sx-cell-muted">{triggerWords(r.triggerKind)}</td>
                  <td><StateChip state={r.state} />{r.error && <span className="wl-muted"> {r.error.message}</span>}</td>
                  <td>{r.recordId ? <Link href={`/records/${r.recordId}`}>Open</Link> : <span className="wl-muted">No record</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <EmptyState bare title="No runs yet" hint="Each time its trigger fires, the run appears here." />}
      </section>
    </div>
  );
}

function Change({ a, model, boards }: { a: AutomationHead; model: BuilderModel; boards: string[] }) {
  const type = model.types.find((t) => t.id === a.objectTypeId);
  const initial: Draft = { mode: "update", key: a.key, name: a.name, objectType: type?.key ?? "", boards, ...draftParts(a.definition as never, type?.fields ?? []) };
  return (
    <div className="wl-page">
      <PageHead back={{ href: `/automations/${a.key}`, label: a.name }} title={`Change ${a.name}`} />
      <AutomationBuilder model={model} initial={initial} previous={{ name: a.name, boards }} />
    </div>
  );
}

/** Withdrawing the opt-in stops the next send at once; allowing it still needs an evaluated model. */
function AiCard({ keyName, ai, canOptIn }: { keyName: string; ai: NonNullable<Awaited<ReturnType<typeof reviewAutomation>>["ai"]>; canOptIn: boolean }) {
  const on = ai.externalSend === true;
  return (
    <Card className="wl-auto-card" title={<span className="wl-row"><AiMark /> AI steps</span>}>
      <dl className="sx-ai-card-facts">
        <dt>Steps</dt><dd>{ai.steps}</dd>
        <dt>Data goes to</dt><dd>{ai.destination}</dd>
        <dt>Answers</dt><dd>Kept as outside data (at most 8 KB), never configuration</dd>
        <dt>Sends AI text out</dt><dd>{ai.sendsAiText ? (on ? "Yes, opted in" : "Refused until a manager opts in")
          : !ai.steps ? `Only a value an AI step wrote: ${on ? "allowed, opted in" : "refused until a manager opts in"}`
          : "No step sends it"}</dd>
      </dl>
      <div className="sx-ai-optin">
        <p>{on
          ? "Later emails and webhooks may carry AI text, when an evaluated model wrote it."
          : "Emails and webhooks can't carry AI text. Drafts a person reviews (a comment, a held email) aren't affected."}</p>
        {canOptIn && (
          <ServerForm action={setAiExternalSendAction}>
            <input type="hidden" name="key" value={keyName} /><input type="hidden" name="enabled" value={on ? "0" : "1"} />
            <PendingButton className={on ? "fx-btn fx-btn-sm" : "fx-btn fx-btn-sm fx-btn-primary"}>{on ? "Stop sending AI text" : "Allow sending AI text"}</PendingButton>
          </ServerForm>
        )}
      </div>
    </Card>
  );
}
