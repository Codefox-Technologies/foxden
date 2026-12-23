import { and, desc, eq, gt } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, type MailServiceKind, type MailServiceState, type MailServiceUse, type RestCause } from "@/lib/db/schema";
import { mailService } from "@/lib/email/transport";
import { mailSetInAdmin } from "@/lib/mail/status";
import { PROVIDER_COPY } from "@/lib/mail/words";
import { canCarry, type ServiceRow } from "./router";
import { listServiceRows } from "./services";
import { KIND_WORDS, kindLine } from "./words";

/** Never its key, a password, Postmark's webhook credentials or a trust anchor. */
export interface ServiceView {
  id: string;
  kind: MailServiceKind;
  name: string;
  kindLine: string;
  use: MailServiceUse | null;
  state: MailServiceState;
  notSetUp: boolean;
  stateWords: string | null;
  restCause: RestCause | null;
  restingUntil: Date | null;
  maxRate: number | null;
  checkedAt: Date | null;
  facts: Record<string, unknown>;
  practice: boolean;
  suite: boolean;
  /** Null while Growth runs alone. */
  setInAdmin: string | null;
  canCarry: boolean;
  createdAt: Date;
  /** Never a secret. */
  settings: ServiceRow["settings"];
}

export function suiteWords(): { line: string; on: boolean } {
  const mail = mailService();
  const where = mailSetInAdmin() ? "set in Foxden Admin" : "set in this server's settings";
  if (!mail.on) return { line: `Not set up, ${where}`, on: false };
  return { line: `${mail.provider === "captured" ? "A test mailbox on this server" : PROVIDER_COPY[mail.provider]}, ${where}`, on: true };
}

export function serviceView(row: ServiceRow): ServiceView {
  const suite = row.kind === "suite";
  const words = suite ? suiteWords() : null;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    kindLine: kindLine(row.kind, row.settings, words?.line ?? KIND_WORDS.suite),
    use: row.use,
    state: row.state,
    notSetUp: suite && !words!.on,
    stateWords: row.stateWords,
    restCause: row.restCause,
    restingUntil: row.restingUntil,
    maxRate: row.maxRate,
    checkedAt: row.checkedAt,
    facts: row.lastCheck ?? {},
    practice: row.practice,
    suite,
    setInAdmin: suite ? mailSetInAdmin() : null,
    canCarry: canCarry(row),
    createdAt: row.createdAt,
    settings: row.settings,
  };
}

export async function listServices(dbx: DbOrTx): Promise<ServiceView[]> {
  return (await listServiceRows(dbx)).map(serviceView);
}

export async function serviceActivity(dbx: DbOrTx, id: string, since: Date, limit = 20): Promise<Array<{ action: string; at: Date; meta: Record<string, unknown> }>> {
  const rows = await dbx
    .select({ action: auditEvents.action, at: auditEvents.at, meta: auditEvents.meta })
    .from(auditEvents)
    .where(and(eq(auditEvents.targetType, "mail_service"), eq(auditEvents.targetId, id), gt(auditEvents.at, since)))
    .orderBy(desc(auditEvents.at))
    .limit(limit);
  return rows.map((r) => ({ action: r.action, at: r.at, meta: (r.meta ?? {}) as Record<string, unknown> }));
}
