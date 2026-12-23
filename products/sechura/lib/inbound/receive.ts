import { sql } from "drizzle-orm";
import { storable, storableDeep } from "@/lib/core/storable";
import { emitTrigger, INBOUND_RETENTION_DAYS, type SuiteOrigin } from "@/lib/automations/contract";
import { offerWaitEvent } from "@/lib/automations/engine/waits";
import type { Id } from "@/lib/core/types";
import { rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { admitOrThrow } from "@/lib/ops/fence";

/**
 * The receiver order for every inbound source: the caller authenticates and validates; ONE transaction
 * inserts the deduplicated `inbound_event` AND its dispatch work; commit; only then does the caller answer
 * 2xx. A duplicate (same workspace, source, external id) inserts nothing and answers 2xx.
 * Under the maintenance fence it is refused with MaintenanceError (503, the sender retries).
 */

export type InboundSource = "webhook" | "email" | "suite";

export interface InboundInput {
  workspaceId: Id;
  endpointId: Id | null;
  source: InboundSource;
  /** The endpoint or mailbox key (what `webhook.received endpoint` / `email.received mailbox` match). */
  channel: string;
  /** Signed webhook-id, Message-ID… Scoped by the caller to its endpoint. */
  externalId: string;
  /** `webhook:<effect id>`, `email:<message id>`; never a bare record id. */
  correlation: string[];
  payload: unknown;
  contractVersion: number;
  /** Kept on the trigger event, so on its runs. */
  origin?: SuiteOrigin;
  /** Extra writes in the same transaction (the IMAP cursor, the Mailgun token). */
  alsoInTx?: (tx: Tx) => Promise<void>;
}

export type InboundResult = { status: "accepted"; id: Id } | { status: "duplicate" };

const TRIGGER_KIND = { webhook: "webhook.received", email: "email.received", suite: "suite.event" } as const;

/** Test-only. Never set in production code. */
export interface ReceiverFaults {
  /** Inside the transaction, after every insert. */
  beforeCommit?: () => Promise<void> | void;
  /** After commit, before the caller answers. */
  afterCommit?: () => Promise<void> | void;
}
const gf = globalThis as unknown as { __sechuraReceiverFaults?: ReceiverFaults };
export const receiverFaults: ReceiverFaults = (gf.__sechuraReceiverFaults ??= {});

export async function receiveInbound(raw: InboundInput): Promise<InboundResult> {
  // Postgres stores neither U+0000 nor a lone surrogate: one from an outsider would fail this transaction on
  // every retry and, for IMAP, block the mailbox.
  const input = { ...raw, externalId: storable(raw.externalId), correlation: raw.correlation.map(storable), payload: storableDeep(raw.payload) };
  const result = await admitOrThrow(() => withCommandTx(async (tx): Promise<InboundResult> => {
    const id = newId();
    const ins = await rows<{ id: Id }>(tx, sql`
      INSERT INTO inbound_event (id, workspace_id, endpoint_id, source, channel, external_id, correlation, payload, contract_version, expires_at)
      VALUES (${id}, ${input.workspaceId}, ${input.endpointId}, ${input.source}, ${input.channel}, ${input.externalId},
              ${toPgArray(input.correlation)}::text[], ${JSON.stringify(input.payload)}::jsonb, ${input.contractVersion},
              now() + make_interval(days => ${INBOUND_RETENTION_DAYS}))
      ON CONFLICT (workspace_id, source, external_id) DO NOTHING RETURNING id`);
    await input.alsoInTx?.(tx);
    if (!ins.length) return { status: "duplicate" };
    const kind = TRIGGER_KIND[input.source];
    await emitTrigger(tx, {
      event: { kind, workspaceId: input.workspaceId, inboundEventId: id, sourceEventId: `inbound_event:${id}`, ...(input.origin ? { origin: input.origin } : {}) },
      // A causal root, nobody's run. Its actor is `external`, never `client`: no principal sent it.
      causalRootId: null, depth: 0, actorKind: "external",
    });
    for (const c of new Set(input.correlation)) {
      await offerWaitEvent(tx, { workspaceId: input.workspaceId, eventType: kind, correlation: c, payload: { inboundEventId: id } });
    }
    await receiverFaults.beforeCommit?.();
    return { status: "accepted", id };
  }));
  await receiverFaults.afterCommit?.();
  return result;
}

export { storable, storableDeep };

/** A Postgres text[] literal, every element quoted. */
function toPgArray(items: string[]): string {
  return `{${items.map((s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}
