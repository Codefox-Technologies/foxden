import type { Decision } from "./decide";
import { closeSpansAtEnd } from "./hold-spans";
import { cancelTransfers } from "./transfer";
import { endExternalLegs } from "./external-transfer";
import { cancelConsultsAtEnd } from "./consult";
import { closePausesAtEnd } from "./recording-pause";
import { endSupervisionsOnCall } from "./supervise";

type Scope = { tenantId: string; clientId: string; interactionId: string };

/**
 * Everything that ends with the contact, in the decision that closes it:
 * both close paths (`session.ended` of the main room, and the customer's last
 * leg ending) call this, so a hang-up while held or while being transferred
 * never leaves a span open or a transfer pending — nor, TX-1, an anchored
 * external leg up after the customer it depended on has gone.
 */
export async function onInteractionClosed(d: Decision, scope: Scope): Promise<void> {
  await closeSpansAtEnd(d, scope);
  await cancelTransfers(d, scope);
  // Decision D1 (stage 5c): a consult in the caller's room ends with it.
  await cancelConsultsAtEnd(d, scope);
  // Stage 5d: a recording paused for sensitive details ends paused (never resumed); the import then finds the gap.
  await closePausesAtEnd(d, scope);
  // Stage 5e: a lead monitoring the call stops with it (her leg ends with the room, CL-1).
  await endSupervisionsOnCall(d, scope.interactionId, "call-ended");
  await endExternalLegs(d, scope);
}
