import { desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";
import type { EventType } from "@/lib/audit/events";
import { personLabel } from "@/lib/guest-label";
import { sentNotEmailed } from "./mail-status";

export type StateEvent = Extract<
  EventType,
  | "created" | "sent" | "viewed" | "recipient_completed" | "recipient_approved" | "recipient_acknowledged"
  | "recipient_delegated" | "declined" | "voided" | "expired" | "completed" | "sealed"
>;

type Tone = "neutral" | "success" | "danger";
type IconName = import("@/packages/brand/react/icons").IconName;
/** A signer's own act names them (`byRecipient`); the rest is the document's. */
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

export const NOT_EMAILED_VERB = "Link ready, not emailed";

/** The page shows a prefix; the whole hash is on the verify page and in the chain export. */
const hashPrefix = (eventHash: string) => eventHash.slice(0, 6);

export function eventWords(type: string): string {
  const look = (STATE_EVENT_LOOK as Record<string, { verb: string; byRecipient?: true }>)[type];
  if (look) return look.byRecipient ? look.verb.charAt(0).toUpperCase() + look.verb.slice(1) : look.verb;
  const words = type.replaceAll("_", " ").replace(/\botp\b/, "one-time code");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `byTool` marks an event an MCP call made, so the card can say who asked for it. */
interface ChainEvent {
  id: string;
  type: string;
  at: Date;
  by: string | null;
  hash: string;
  /** Mail was off when it went out. */
  notEmailed: boolean;
  byTool: boolean;
}

/** Must match what `lib/mcp/tools.ts` stamps on the events an MCP call makes. */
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
    type: row.type,
    at: row.createdAt,
    by: personLabel(row.actorName, row.actorEmail) || null,
    hash: hashPrefix(row.eventHash),
    notEmailed: notEmailed.has(row.id),
    byTool: row.authMethod === MCP_AUTH_METHOD,
  }));
}
