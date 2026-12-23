import { recordPath, recordRef, type SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { formatDate } from "@codefox/shared/format";
import { documents } from "@/lib/db/schema";
import { deriveStatus, type DocumentStatus, type LifecycleTimestamps } from "@/lib/lifecycle";
import { urlOn } from "@codefox/shared/http/base-path.ts";

/**
 * A declined or expired document is `voided` in the contract's words: it will not be signed. The line beside
 * it says which.
 */

const STATE: Record<DocumentStatus, "draft" | "out" | "completed" | "voided"> = {
  draft: "draft",
  pending: "out",
  completed: "completed",
  declined: "voided",
  expired: "voided",
  voided: "voided",
};

export const SUITE_DOCUMENT_COLUMNS = {
  id: documents.id,
  title: documents.title,
  ownerId: documents.ownerId,
  visibility: documents.visibility,
  sentAt: documents.sentAt,
  completedAt: documents.completedAt,
  declinedAt: documents.declinedAt,
  voidedAt: documents.voidedAt,
  expiresAt: documents.expiresAt,
};

type SuiteDocumentRow = LifecycleTimestamps & { id: string; title: string };

function detailOf(status: DocumentStatus, doc: SuiteDocumentRow): string | null {
  const on = (d: Date | null) => (d ? ` ${formatDate(d, { timeZone: "UTC" })}` : "");
  switch (status) {
    case "completed":
      return `Signed${on(doc.completedAt)}`;
    case "pending":
      return `Out for signature${on(doc.sentAt)}`;
    case "declined":
      return `Declined${on(doc.declinedAt)}`;
    case "voided":
      return `Voided${on(doc.voidedAt)}`;
    case "expired":
      return `Expired${on(doc.expiresAt)}`;
    case "draft":
      return null;
  }
}

export function toSuiteRecord(doc: SuiteDocumentRow, origin: string, now = new Date()): SuiteRecord {
  const ref = { app: "corsac" as const, type: "document", id: doc.id };
  const status = deriveStatus(doc, now);
  return {
    ref: recordRef(ref),
    title: doc.title.trim().slice(0, 300) || doc.id,
    detail: detailOf(status, doc),
    url: urlOn(origin, recordPath(ref)!).toString(),
    state: STATE[status],
  };
}
