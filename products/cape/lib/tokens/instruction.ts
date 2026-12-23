import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";

import { db, type DbOrTx } from "@/lib/db/client";
import { admissions, instructionTokens, interactions, legs, mediaSessions } from "@/lib/db/schema/engine";
import { adapterBindings } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";

/**
 * A second presentation is refused, not deduplicated. It may be a genuine retry for the same call, but no delivered
 * field is proven to tell that from reuse by another call, so both are refused.
 */

type InstructionPurpose = "inbound" | "agent-join" | "originate" | "fallback";

export interface MintArgs {
  interactionId: string;
  mediaSessionId: string;
  legId: string;
  admissionId: string;
  routingGeneration: number;
  plan: Record<string, unknown>;
  planRevision: number;
  purpose: InstructionPurpose;
  ttlSeconds?: number;
  documentPlan?: (credential: MintedToken) => Record<string, unknown>;
}

export interface MintedToken {
  id: string;
  /** The secret that goes in the URL. Never stored; only its hash is. */
  token: string;
}

export type SpendResult =
  | {
      status: "spent";
      id: string;
      plan: Record<string, unknown>;
      planRevision: number;
      interactionId: string | null;
      mediaSessionId: string | null;
      routingGeneration: number;
      purpose: InstructionPurpose;
    }
  | { status: "refused"; reason: "unknown" | "expired" | "already_spent" | "purpose_mismatch" | "call_mismatch" | "stale_generation" | "authority_revoked" | "unsupported_purpose" | "driver_not_instance_driver" };

/**
 * A voice URL can sit in Twilio's logs or a support ticket, so the token has real entropy and only its hash is
 * stored.
 */
const TOKEN_BYTES = 32;
const DEFAULT_TTL_SECONDS = 15 * 60;

function hash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function mintInstructionToken(args: MintArgs, writer: DbOrTx = db): Promise<MintedToken> {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  const id = newId("itk");
  const ttl = args.ttlSeconds ?? DEFAULT_TTL_SECONDS;

  if (!Number.isSafeInteger(ttl) || ttl <= 0) throw new Error("invalid instruction token lifetime");
  await writer.insert(instructionTokens).values({
    id,
    tokenHash: hash(token),
    interactionId: args.interactionId ?? null,
    mediaSessionId: args.mediaSessionId ?? null,
    routingGeneration: args.routingGeneration,
    // Authorization and the sealed document are adapter-private. Old unbound
    // token rows are refused on consumption, never upgraded by guessing.
    plan: { instruction: args.plan, authorization: { v: 1, legId: args.legId, admissionId: args.admissionId },
      ...(args.documentPlan ? { document: args.documentPlan({ id, token }) } : {}) },
    planRevision: args.planRevision,
    purpose: args.purpose,
    expiresAt: sql`clock_timestamp() + ${ttl} * interval '1 second'`,
  });

  return { id, token };
}

export interface InstructionUse {
  /**
   * The driver of the route the token was presented on, never one from the body. The engine binds legs only under the
   * instance driver, so another driver's route is refused by name.
   */
  driver: DriverId;
  /** Handler-owned expectations, never read from the token being presented. */
  purpose: InstructionPurpose;
  kind: string;
  /** Single, signature-verified fields; the HTTP handler must validate these first. */
  accountSid: string;
  callSid: string;
  legId: string;
}

/**
 * Lock the token and every authority row so revocation cannot race the authorization, and check expiry with the DB
 * clock AFTER the locks, never with transaction now().
 */
export async function spendInstructionToken(token: string, expected: InstructionUse): Promise<SpendResult> {
  if (expected.driver !== driverConfig().id) return { status: "refused", reason: "driver_not_instance_driver" };
  return db.transaction(async (tx): Promise<SpendResult> => {
    const [row] = await tx.select().from(instructionTokens)
      .where(eq(instructionTokens.tokenHash, hash(token))).for("update");
    if (!row) return { status: "refused", reason: "unknown" };
    if (row.spentAt) return { status: "refused", reason: "already_spent" };
    const instruction = row.plan.instruction as Record<string, unknown> | undefined;
    const authority = row.plan.authorization as { v?: number; legId?: string; admissionId?: string } | undefined;
    if (row.purpose !== expected.purpose || instruction?.kind !== expected.kind) {
      return { status: "refused", reason: "purpose_mismatch" };
    }
    // The other purposes need their own session/agent authority rules. Refuse
    // until those paths exist rather than treating this inbound check as enough.
    if (row.purpose !== "inbound") return { status: "refused", reason: "unsupported_purpose" };
    if (authority?.v !== 1 || !authority.legId || !authority.admissionId ||
        !row.interactionId || !row.mediaSessionId) return { status: "refused", reason: "authority_revoked" };
    if (authority.legId !== expected.legId) return { status: "refused", reason: "call_mismatch" };

    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, row.interactionId)).for("update");
    const [session] = await tx.select().from(mediaSessions).where(eq(mediaSessions.id, row.mediaSessionId)).for("update");
    const [leg] = await tx.select().from(legs).where(eq(legs.id, authority.legId)).for("update");
    const [admission] = await tx.select().from(admissions).where(eq(admissions.id, authority.admissionId)).for("update");
    const [binding] = await tx.select().from(adapterBindings).where(and(
      eq(adapterBindings.driver, expected.driver), eq(adapterBindings.ourKind, "leg"),
      eq(adapterBindings.providerScope, expected.accountSid), eq(adapterBindings.providerId, expected.callSid),
    )).for("update");
    if (!binding || binding.ourId !== authority.legId) return { status: "refused", reason: "call_mismatch" };
    if (interaction?.routingGeneration !== row.routingGeneration || admission?.routingGeneration !== row.routingGeneration) {
      return { status: "refused", reason: "stale_generation" };
    }
    if (interaction.state !== "live" || session?.state !== "open" || !leg || !["ringing", "answered"].includes(leg.state) ||
        binding.state !== "live" || admission?.state !== "admitted" || admission.role !== "customer" ||
        leg.role !== "customer" || leg.interactionId !== interaction.id || session.interactionId !== interaction.id ||
        admission.interactionId !== interaction.id || admission.mediaSessionId !== session.id || admission.legId !== leg.id) {
      return { status: "refused", reason: "authority_revoked" };
    }

    const [spent] = await tx.update(instructionTokens).set({ spentAt: sql`clock_timestamp()` })
      .where(and(eq(instructionTokens.id, row.id), isNull(instructionTokens.spentAt),
        sql`${instructionTokens.expiresAt} > clock_timestamp()`)).returning();
    if (!spent) return { status: "refused", reason: "expired" };
    return {
      status: "spent", id: row.id, plan: instruction!, planRevision: row.planRevision,
      interactionId: row.interactionId, mediaSessionId: row.mediaSessionId,
      routingGeneration: row.routingGeneration, purpose: row.purpose,
    };
  });
}
