import { and, asc, count, desc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";
import type { EventType } from "@/lib/audit/events";
import { personLabel } from "@/lib/guest-label";
import { MAIL_EVENT_TYPES, sentNotEmailed } from "./mail-status";

/**
 * Corsac's instrument (den canon v9, section 8): the audit column beside the
 * documents list. The "now" rule at its head, then the newest events that
 * CHANGED a document's state, each with the start of its hash in mono; tone on
 * outcomes only. Mail receipts, consent, field writes and reminders are in each
 * document's own chain and on its verify page; they did not move a document.
 */
export const STATE_EVENTS = [
  "created", "sent", "viewed", "recipient_completed", "recipient_approved", "recipient_acknowledged",
  "recipient_delegated", "declined", "voided", "expired", "completed", "sealed",
] as const satisfies readonly EventType[];
export type StateEvent = (typeof STATE_EVENTS)[number];

type Tone = "neutral" | "success" | "danger";
type IconName = import("@/packages/brand/react/icons").IconName;
/** How each event reads in the column: a signer's own act names them (`byRecipient`), the rest is the document's. */
export const STATE_EVENT_LOOK: Record<StateEvent, { verb: string; icon: IconName; tone: Tone; byRecipient?: true }> = {
  created: { verb: "Created", icon: "file-plus-2", tone: "neutral" },
  sent: { verb: "Sent", icon: "send", tone: "neutral" },
  viewed: { verb: "opened it", icon: "eye", tone: "neutral", byRecipient: true },
  recipient_completed: { verb: "signed", icon: "signature", tone: "success", byRecipient: true },
  recipient_approved: { verb: "approved it", icon: "badge-check", tone: "success", byRecipient: true },
  recipient_acknowledged: { verb: "acknowledged it", icon: "badge-check", tone: "success", byRecipient: true },
  recipient_delegated: { verb: "passed it on", icon: "user-plus", tone: "neutral", byRecipient: true },
  declined: { verb: "declined", icon: "circle-x", tone: "danger", byRecipient: true },
  voided: { verb: "Voided", icon: "ban", tone: "neutral" },
  expired: { verb: "Expired", icon: "clock", tone: "neutral" },
  completed: { verb: "Everyone has signed", icon: "circle-check", tone: "success" },
  sealed: { verb: "Sealed, certificate ready", icon: "lock", tone: "success" },
};

export interface AuditColumnEvent {
  id: string;
  documentId: string;
  type: StateEvent;
  at: Date;
  /** The recipient whose act it was, when it was one. */
  by: string | null;
  /** The first six characters of the event's hash (canon 8). */
  hash: string;
  /** A `sent` the chain shows never became an email: mail was off when it went out. */
  notEmailed: boolean;
}

/** How a `notEmailed` send reads, in place of "Sent". */
export const NOT_EMAILED_VERB = "Link ready, not emailed";

/** The six-character hash prefix the column shows; the whole hash is on the verify page and in the chain export. */
export const hashPrefix = (eventHash: string) => eventHash.slice(0, 6);

/**
 * The `limit` newest state events across `documentIds`, and how many there are
 * in all. The ids are the list's own rows, already narrowed to what the viewer
 * may see, so the column can never name a document the list does not.
 */
export async function auditColumn(
  dbx: DbOrTx,
  documentIds: readonly string[],
  limit = 8,
): Promise<{ events: AuditColumnEvent[]; total: number }> {
  if (documentIds.length === 0) return { events: [], total: 0 };
  const where = and(inArray(auditEvents.documentId, [...documentIds]), inArray(auditEvents.type, [...STATE_EVENTS]));
  const [rows, [{ total }]] = await Promise.all([
    dbx
      .select({
        id: auditEvents.id,
        documentId: auditEvents.documentId,
        type: auditEvents.type,
        createdAt: auditEvents.createdAt,
        actorName: auditEvents.actorName,
        actorEmail: auditEvents.actorEmail,
        eventHash: auditEvents.eventHash,
      })
      .from(auditEvents)
      .where(where)
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.seq))
      .limit(limit),
    dbx.select({ total: count() }).from(auditEvents).where(where),
  ]);
  const sentDocs = [...new Set(rows.filter((r) => r.type === "sent").map((r) => r.documentId))];
  const notEmailed = sentNotEmailed(
    sentDocs.length === 0
      ? []
      : await dbx
          .select({ id: auditEvents.id, type: auditEvents.type, payload: auditEvents.payload })
          .from(auditEvents)
          .where(
            and(
              inArray(auditEvents.documentId, sentDocs),
              inArray(auditEvents.type, ["sent", "reminder_sent", ...MAIL_EVENT_TYPES]),
            ),
          )
          .orderBy(asc(auditEvents.documentId), asc(auditEvents.seq)),
  );
  return {
    total: Number(total),
    events: rows.map((row) => {
      const type = row.type as StateEvent;
      return {
        id: row.id,
        documentId: row.documentId,
        type,
        at: row.createdAt,
        by: STATE_EVENT_LOOK[type].byRecipient ? personLabel(row.actorName, row.actorEmail) || null : null,
        hash: hashPrefix(row.eventHash),
        notEmailed: notEmailed.has(row.id),
      };
    }),
  };
}

/** Every event type in plain words, for a document's own chain on its page. */
export function eventWords(type: string): string {
  const look = (STATE_EVENT_LOOK as Record<string, { verb: string; byRecipient?: true }>)[type];
  if (look) return look.byRecipient ? look.verb.charAt(0).toUpperCase() + look.verb.slice(1) : look.verb;
  const words = type.replaceAll("_", " ").replace(/\botp\b/, "one-time code");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * One document's whole chain, newest first, for the Activity card on its page. `byTool` marks an event an MCP
 * call made (through the codefox gateway: a person's AI, or an agent identity), so the card can say who asked
 * for it on a machine line rather than leave a create or a send unattributed.
 */
export type ChainEvent = Omit<AuditColumnEvent, "type"> & { type: string; byTool: boolean };

/** The auth method `lib/mcp/tools.ts` stamps on the events an MCP call makes. */
export const MCP_AUTH_METHOD = "mcp_api_key";

export async function documentChain(dbx: DbOrTx, documentId: string): Promise<ChainEvent[]> {
  const rows = await dbx
    .select({
      id: auditEvents.id,
      type: auditEvents.type,
      createdAt: auditEvents.createdAt,
      actorName: auditEvents.actorName,
      actorEmail: auditEvents.actorEmail,
      authMethod: auditEvents.authMethod,
      eventHash: auditEvents.eventHash,
      payload: auditEvents.payload,
    })
    .from(auditEvents)
    .where(eq(auditEvents.documentId, documentId))
    .orderBy(desc(auditEvents.seq));
  const notEmailed = sentNotEmailed([...rows].reverse());
  return rows.map((row) => ({
    id: row.id,
    documentId,
    type: row.type,
    at: row.createdAt,
    by: personLabel(row.actorName, row.actorEmail) || null,
    hash: hashPrefix(row.eventHash),
    notEmailed: notEmailed.has(row.id),
    byTool: row.authMethod === MCP_AUTH_METHOD,
  }));
}
