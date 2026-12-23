/**
 * Corsac's webhooks, checked in order:
 * 1. Without `CORSAC_WEBHOOK_SECRET` and the connection, 404.
 * 2. `X-Corsac-Signature` over the exact body, in constant time. Anything else is 401, and nothing is read
 * from the body before it holds.
 * 3. An event for a document no room made, or since superseded, is answered 202 and ignored: a refusal
 * would only make Corsac retry it.
 * 4. `X-Corsac-Delivery` is fresh on every attempt and outside the signature, so the event is keyed on the
 * signed body (`<event>:<documentId>`). It is kept once per step in `gate_events`, and an older event
 * never undoes a newer state.
 */
import { verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { and, eq } from "drizzle-orm";
import { z } from "zod/v3";
import { corsacEvents } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { corsacDocuments } from "@/lib/db/schema";
import { signedUndone } from "@/lib/brain/moments/signed";
import { applyFact } from "@/lib/rooms/gate/events";
import { WEBHOOK_EVENTS } from "./words";

export const SIGNATURE_HEADER = "x-corsac-signature";

export interface CorsacDelivery {
  signature: string | null;
  /** `X-Corsac-Delivery`: kept with the event for whoever reads it, never relied on. */
  deliveryId: string | null;
  body: string;
}

export interface Answer {
  status: 200 | 202 | 400 | 401 | 404;
  message: string;
}

/** The body Corsac sends (`emitWebhookEvent` in products/corsac/lib/webhooks/emit.ts): flat, not an envelope. */
const eventShape = z.object({
  event: z.string().min(1).max(80),
  timestamp: z.string().datetime({ offset: true }),
  documentId: z.string().min(1).max(200),
});

/** What each event Library follows makes of the step: done, or not and why. */
const FACTS: Record<(typeof WEBHOOK_EVENTS)[number], { done: boolean; why: string }> = {
  "document.completed": { done: true, why: "completed" },
  "document.voided": { done: false, why: "voided" },
  "document.declined": { done: false, why: "declined" },
  "document.expired": { done: false, why: "expired" },
};

const TAKEN = { applied: "Applied.", older: "Taken: older than what the room knows, so it changed nothing.", duplicate: "Taken already." } as const;

export async function receiveCorsacWebhook(db: Db, d: CorsacDelivery, now = new Date()): Promise<Answer> {
  const events = corsacEvents();
  if (!events) return { status: 404, message: "Corsac's events are not set up on this Vulpes." };
  if (!verifySignature(d.body, events.webhookSecret, d.signature)) return { status: 401, message: "The signature does not match this Vulpes' Corsac webhook secret." };
  let raw: unknown;
  try {
    raw = JSON.parse(d.body);
  } catch {
    return { status: 400, message: "A Corsac event is JSON." };
  }
  const e = eventShape.safeParse(raw);
  if (!e.success) return { status: 400, message: "Not a Corsac event: it names its event, its time and its document." };
  const fact = FACTS[e.data.event as keyof typeof FACTS];
  if (!fact) return { status: 202, message: `Ignored: ${e.data.event}. Vulpes follows ${WEBHOOK_EVENTS.join(", ")}.` };
  const [doc] = await db.select().from(corsacDocuments).where(and(eq(corsacDocuments.corsacDocumentId, e.data.documentId), eq(corsacDocuments.status, "sent")));
  if (!doc) return { status: 202, message: "Ignored: not a document a room's gate is waiting on." };
  const folded = await applyFact(
    db,
    { step: { id: doc.stepId, organisationId: doc.organisationId, roomId: doc.roomId }, inviteeId: doc.inviteeId },
    { done: fact.done, why: fact.why, ref: e.data.documentId, at: new Date(e.data.timestamp) },
    { source: "corsac", id: `${e.data.event}:${e.data.documentId}`, data: { event: e.data.event, delivery: d.deliveryId?.slice(0, 100) ?? null } },
    now,
  );
  // A signed copy the brain filed of it (H11's moment, lib/brain/moments/signed.ts) is withdrawn with it.
  if (folded === "applied" && !fact.done) await signedUndone(db, doc.organisationId, e.data.documentId, fact.why);
  return { status: 200, message: TAKEN[folded] };
}
