import type { Decision } from "./decide";
import { closeSpansAtEnd } from "./hold-spans";
import { cancelTransfers } from "./transfer";
import { endExternalLegs } from "./external-transfer";
import { cancelConsultsAtEnd } from "./consult";
import { closePausesAtEnd } from "./recording-pause";
import { endSupervisionsOnCall } from "./supervise";

type Scope = { tenantId: string; clientId: string; interactionId: string };

/**
 * Everything that ends with the contact, in the decision that closes it. Both close paths call this, so a hang-up
 * never leaves a hold span open, a transfer pending, or an external leg up after its customer has gone.
 */
export async function onInteractionClosed(d: Decision, scope: Scope): Promise<void> {
  await closeSpansAtEnd(d, scope);
  await cancelTransfers(d, scope);
  await cancelConsultsAtEnd(d, scope);
  // Never resumed: the import then finds the gap.
  await closePausesAtEnd(d, scope);
  await endSupervisionsOnCall(d, scope.interactionId, "call-ended");
  await endExternalLegs(d, scope);
}
