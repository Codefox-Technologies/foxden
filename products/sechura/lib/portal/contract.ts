import type { Actor } from "@/lib/access/actor";
import type { DecideResult, Decision } from "@/lib/core/approvals/approvals";
import type { RecordChange } from "@/lib/core/records/hooks";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/client";
import { portalRead } from "./read";

/**
 * The rules every portal path keeps; each function here fails closed.
 * - The portal reads ONLY through withPortalRead, as wl_portal, never through lib/core reads or the wl_app
 * pool. A record outside the projection answers exactly like a missing id.
 * - A client's account comes from the portal session, never from a request body.
 * - A client's write is an ordinary domain command, after authorizeClientAction.
 * Runtime imports here: only ./read and ./writers; everything else is `import type`.
 */

export { CLIENT_ACTIONS, type ClientAction } from "./client-actions";

/**
 * Built only by currentPortalActor, from a live portal session, or by a test factory; never from anything
 * a request says. A contact at two customers is two identities.
 */
export interface PortalActor {
  readonly kind: "portal";
  readonly workspaceId: Id;
  /** The client principal (principal.kind = 'client'). */
  readonly principalId: Id;
  /** The only account this actor reads or acts for. */
  readonly clientAccountId: Id;
  readonly name: string;
  readonly email: string;
  /** Null only for a test actor. */
  readonly sessionId: Id | null;
}

declare const portalTxBrand: unique symbol;
/**
 * On the wl_portal pool, read-only, with app.client_account_id set for this transaction only. Deliberately
 * not a `Tx`: no core read or command accepts one.
 */
export interface PortalTx {
  readonly execute: Tx["execute"];
  readonly [portalTxBrand]: true;
}

/** Write paths the write hooks don't see. */
export type ProjectionCause = "conversion" | "bulk_job" | "derived" | "undo" | "restore" | "import" | "config"
  /**
   * An AI mark is set after the write's own projection ran, so the value and history are projected again: a
   * client never keeps a model's words from before the mark.
   */
  | "ai_mark";
export type ProjectionEvent =
  /** One record command, as its write hooks see it. */
  | { kind: "record"; change: RecordChange }
  /** Records rewritten outside the write hooks, followed row by row. */
  | { kind: "records"; workspaceId: Id; recordIds: Id[]; cause: ProjectionCause }
  /** A board that can't be followed row by row: its next generation is rebuilt and published. */
  | { kind: "board"; workspaceId: Id; boardId: Id; cause: ProjectionCause };
/** Inside the writing transaction: the projection commits with the write, or not at all. */
export type ProjectionWriter = (tx: Tx, event: ProjectionEvent) => Promise<void>;

export interface ClientActionGrant {
  /**
   * On the `portal` channel, carrying a PortalCommandGrant for exactly this write. (Approve carries none:
   * the vote goes through decideAsClient.)
   */
  actor: Actor;
  /** Null for a request, which creates one. */
  recordId: Id | null;
  boardId: Id;
}

/**
 * One read-only repeatable-read transaction, with `SET LOCAL` account and workspace. Fails closed: no
 * PORTAL_DATABASE_URL, or a pool whose role could read beyond the projection, and nothing is read.
 */
export async function withPortalRead<T>(actor: PortalActor, fn: (tx: PortalTx) => Promise<T>): Promise<T> {
  return portalRead(actor, fn);
}

/**
 * For a client approver of the record's account; never grants a read of the record. Loaded on call, so
 * this module's static imports stay type-only.
 */
export async function decideAsClient(
  tx: Tx, actor: PortalActor, input: { approvalId: Id; generation: number; decision: Decision; comment?: string },
): Promise<DecideResult> {
  return (await import("@/lib/core/approvals/external")).decideAsClient(tx, actor, input);
}
