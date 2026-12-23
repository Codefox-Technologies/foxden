import { deliverDocument, voidSuperseded } from "@/lib/integrations/corsac/documents";
import type { DeliveryHandlers } from "../jobs";

const ids = (payload: Record<string, unknown>) => ({ organisationId: String(payload.organisationId ?? ""), documentId: String(payload.documentId ?? "") });

export const jobs: DeliveryHandlers["jobs"] = {
  "library.deliver.corsac.document": (payload, { db, lastAttempt }) => deliverDocument(db, ids(payload), { lastAttempt }),
  "library.deliver.corsac.void": (payload, { db }) => voidSuperseded(db, ids(payload)),
};
export const periodic: DeliveryHandlers["periodic"] = [];
