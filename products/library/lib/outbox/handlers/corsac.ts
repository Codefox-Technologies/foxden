/**
 * Corsac (design §11.4, §14) in the delivery lane, with the organisation service
 * identity's key while `corsac()` is set:
 *
 * - `library.deliver.corsac.document`: a gate's document made from its template and sent
 *   (lib/integrations/corsac/documents.ts's `deliverDocument`). Corsac refusing it fails it for the
 *   owner to see; Corsac not answering is tried again.
 * - `library.deliver.corsac.void`: a superseded document voided in Corsac, so nobody signs it.
 *
 * Reconciling the steps' states with Corsac is the gate's own periodic task (./gate.ts), which reads
 * every connected source, Corsac's included.
 */
import { deliverDocument, voidSuperseded } from "@/lib/integrations/corsac/documents";
import type { DeliveryHandlers } from "../jobs";

const ids = (payload: Record<string, unknown>) => ({ organisationId: String(payload.organisationId ?? ""), documentId: String(payload.documentId ?? "") });

export const jobs: DeliveryHandlers["jobs"] = {
  "library.deliver.corsac.document": (payload, { db, lastAttempt }) => deliverDocument(db, ids(payload), { lastAttempt }),
  "library.deliver.corsac.void": (payload, { db }) => voidSuperseded(db, ids(payload)),
};
export const periodic: DeliveryHandlers["periodic"] = [];
