import type { Actor } from "@/lib/access/actor";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { writeCsv } from "@/lib/io/csv";
import type { Cell } from "@/lib/io/sheet";
import { actionLabel, CHANNEL_LABELS, detailText, SOURCE_LABELS } from "./labels";
import { listAuditEvents, requireAuditReader, type AuditEventView, type AuditFilter } from "./read";
import { recordSecurityEvent } from "./security";

/**
 * The same reader and redactions as the audit log. The export itself is recorded. Cells pass through
 * lib/io/csv's formula guard.
 */
export const EXPORT_CAP = 10_000;
const PAGE = 500;

const HEADERS = ["When (UTC)", "Source", "What", "Action", "Who", "Who is", "Channel", "Target", "Private", "Details", "IP address"];

function row(e: AuditEventView): Cell[] {
  return [
    e.at.toISOString(), SOURCE_LABELS[e.source], actionLabel(e), e.action, e.actor?.name ?? "", e.actor?.kind ?? "",
    e.channel ? (CHANNEL_LABELS as Record<string, string>)[e.channel] ?? e.channel : "",
    e.target?.label ?? "", e.private ? "yes" : "no", detailText(e.detail), e.ip ?? "",
  ];
}

export async function exportAuditCsv(actor: Actor, filter: AuditFilter): Promise<{ body: Buffer; rows: number; truncated: boolean }> {
  requireAuditReader(actor);
  const { events, truncated } = await withReadSnapshot(async (tx) => {
    const out: AuditEventView[] = [];
    let cursor: string | null = null;
    while (out.length < EXPORT_CAP) {
      const page = await listAuditEvents(tx, actor, filter, { cursor, limit: Math.min(PAGE, EXPORT_CAP - out.length) });
      out.push(...page.events);
      cursor = page.nextCursor;
      if (!cursor) return { events: out, truncated: false };
    }
    return { events: out, truncated: true };
  });
  await withCommandTx((tx) => recordSecurityEvent(tx, {
    kind: "audit.exported", actor,
    detail: {
      rows: events.length, ...(truncated ? { truncated } : {}), ...(filter.source ? { source: filter.source } : {}),
      ...(filter.channel ? { channel: filter.channel } : {}), ...(filter.actorId ? { person: filter.actorId } : {}),
      ...(filter.since ? { since: filter.since.toISOString() } : {}),
    },
  }));
  return { body: writeCsv(HEADERS, events.map(row)), rows: events.length, truncated };
}
