import { SettingsPage } from "@/components/config/SettingsPage";
import Form from "next/form";
import Link from "next/link";
import { sql } from "drizzle-orm";
import { Download, Lock } from "lucide-react";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { requirePageActor } from "@/lib/auth/page";
import { withReadSnapshot, rows } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import { AUDIT_CHANNELS, AUDIT_PERIODS, AUDIT_SOURCES, canReadAudit, listAuditEvents, type AuditEventView } from "@/lib/audit/read";
import { actionLabel, auditQuery, CHANNEL_LABELS, detailWords, PERIOD_LABELS, SOURCE_LABELS } from "@/lib/audit/labels";
import { EXPORT_CAP } from "@/lib/audit/export";
import { Person } from "@/packages/brand/react/Avatar";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";

export const dynamic = "force-dynamic";
export const metadata = { title: "Activity log" };

const PATH = "/settings/audit";

/** Admins only. An event on a board the admin can't read says only that it happened. */
export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor(PATH);
  const head = {
    title: "Activity log",
    description: "Who did what, and when: sign-ins and access, record changes, changes to the workspace, approvals, what automations sent, secrets and public links. Newest first. Something that happened on a private board you're not on shows that it happened, never what it was.",
  };
  if (!canReadAudit(actor)) return <SettingsPage className="sx-cfg" {...head}><EmptyState title="Only a manager can see the activity log" hint="Ask a manager if something here needs to change." /></SettingsPage>;

  const q = auditQuery(await searchParams);
  const { page, people, error } = await withReadSnapshot(async (tx) => {
    const people = await rows<{ id: Id; name: string; kind: string }>(tx, sql`
      SELECT id, name, kind FROM principal
      WHERE workspace_id = ${actor.principal.workspaceId} AND kind IN ('member', 'guest', 'agent') ORDER BY lower(name), id`);
    try {
      return { page: await listAuditEvents(tx, actor, q.filter, { cursor: q.cursor }), people, error: null };
    } catch (e) {
      if ((e as { code?: string }).code !== "validation") throw e;
      return { page: { events: [], nextCursor: null }, people, error: (e as Error).message };
    }
  });
  const filtered = Object.values(q.values).some(Boolean);
  const exportHref = hrefWith(`${PATH}/export`, q.values);

  return (
    <SettingsPage className="sx-cfg sx-audit" {...head} actions={<a className="fx-btn fx-btn-sm" href={exportHref} download title={`Up to ${EXPORT_CAP.toLocaleString("en-GB")} events, with these filters`}>
        <Download size={14} strokeWidth={1.75} aria-hidden /> Export CSV
      </a>}>
      <Form action={PATH} className="sx-audit-bar">
        <FilterMenu submitOnChange defaultValue={q.values} facets={[
          { name: "source", label: "Source", options: AUDIT_SOURCES.map((s) => ({ value: s, label: SOURCE_LABELS[s] })) },
          { name: "actor", label: "Person", options: people.map((p) => ({ value: p.id, label: p.name, avatar: p.kind !== "agent" })) },
          { name: "channel", label: "Channel", options: AUDIT_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] })) },
          { name: "period", label: "Period", anyLabel: "Any time", options: (Object.keys(AUDIT_PERIODS) as Array<keyof typeof AUDIT_PERIODS>).map((p) => ({ value: p, label: PERIOD_LABELS[p] })) },
        ]} />
      </Form>
      {error && <Alert tone="danger" live="assertive">{error} <Link href={hrefWith(PATH, { ...q.values })}>Newest events</Link></Alert>}
      {page.events.length === 0 ? (
        <EmptyState filtered={filtered} title={filtered ? "Nothing matches these filters" : "Nothing recorded yet"}
          hint={filtered ? "Clear a filter, or pick a longer period." : "Sign-ins, changes and approvals appear here as they happen."} />
      ) : (
        <div className="fx-table-wrap">
          <table className="fx-table fx-table-stack" aria-label="Activity log">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
                <th scope="col">Target</th>
                <th scope="col" className="fx-col-secondary">Details</th>
              </tr>
            </thead>
            <tbody>
              {page.events.map((e) => <Row key={e.id} e={e} />)}
            </tbody>
          </table>
        </div>
      )}
      {(q.cursor || page.nextCursor) && (
        <nav className="sx-audit-pager" aria-label="Pages">
          {q.cursor && <Link className="fx-btn fx-btn-ghost fx-btn-sm" href={hrefWith(PATH, q.values)}>Newest</Link>}
          {page.nextCursor && <Link className="fx-btn fx-btn-sm" href={hrefWith(PATH, { ...q.values, cursor: page.nextCursor })}>Older events</Link>}
        </nav>
      )}
    </SettingsPage>
  );
}

function Row({ e }: { e: AuditEventView }) {
  const details = [detailWords(e.detail), e.ip ? `IP ${e.ip}` : "", e.channel ? (CHANNEL_LABELS as Record<string, string>)[e.channel] ?? e.channel : ""]
    .filter(Boolean).join(" · ");
  return (
    <tr data-private={e.private || undefined}>
      <td className="sx-audit-when">
        <LocalTime at={e.at} format="relative" past />
      </td>
      <td>
        {e.actor
          ? e.actor.kind === "member" || e.actor.kind === "guest" ? <Person name={e.actor.name} size="xs" /> : <span>{e.actor.name}</span>
          : <span className="wl-muted">{e.channel === "public" ? "A visitor" : e.channel === "operator" ? "The server's operator" : "Nobody signed in"}</span>}
      </td>
      <td className="fx-cell-primary">{actionLabel(e)}</td>
      <td>
        {e.private ? (
          <span className="sx-audit-private"><Lock size={12} strokeWidth={1.75} aria-hidden /> {e.target?.label}</span>
        ) : e.target?.href ? <Link href={e.target.href}>{e.target.label}</Link> : e.target ? <span>{e.target.label}</span> : null}
      </td>
      <td className="fx-col-secondary sx-audit-detail">{details || <span className="fx-sr-only">No details</span>}</td>
    </tr>
  );
}
