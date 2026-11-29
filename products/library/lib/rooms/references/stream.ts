/**
 * A reference's bytes for one response: asked of the source, fetched, checked against the
 * pinned SHA-256 (./deliver.ts), and handed to lib/rooms/http.ts, which streams them through the rooms origin into
 * the room's PDF viewer, stamped when the item says so. They live in memory for that one response: nothing here
 * writes to the file store or the database but a refusal's code.
 *
 * What is remembered, for the life of the process, is what the bytes say about themselves and nothing of their
 * content: whether they are a PDF (so the item's page draws the viewer or offers the download) and a PDF's page
 * count (so a beat's per-page reading time is kept, lib/rooms/visits/parts.ts), keyed by the pinned hash.
 */
import type { OutsiderDenial } from "@codefox/shared/contracts/outsider-delivery.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { ItemView } from "@/lib/rooms/deliver";
import type { Taker } from "@/lib/rooms/gate/visit";
import { rememberPdf } from "@/lib/rooms/visits/parts";
import { askReference, fetchReference, recordRefusal } from "./deliver";

export type ReferenceView = Extract<ItemView, { state: "reference" }>;

export type ReferenceBytes = { ok: true; bytes: Uint8Array; pdf: boolean } | { ok: false; code: OutsiderDenial };

const kinds = new Map<string, "pdf" | "other">();

/** Whether a pinned document is a PDF, once this process has seen its bytes; null before. */
export const referenceKind = (sha256: string): "pdf" | "other" | null => kinds.get(sha256) ?? null;

const isPdf = (bytes: Uint8Array) => Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";

/** The reference's bytes for this visitor now, or the code the source (or the hash) refused them with, kept for the owner. */
export async function referenceBytes(db: DbOrTx, who: Taker, view: ReferenceView): Promise<ReferenceBytes> {
  const at = { organisationId: who.room.organisationId, roomId: who.room.id, inviteeId: who.invitee.id, itemId: view.item.id };
  const answer = await askReference(db, who, view.reference);
  if (!answer.ok) {
    await recordRefusal(db, at, answer.code);
    return answer;
  }
  const got = await fetchReference(who.room.organisationId, view.reference, answer.url);
  if (!got.ok) {
    await recordRefusal(db, at, got.code);
    return got;
  }
  const pdf = isPdf(got.bytes);
  if (kinds.size > 2000) kinds.delete(kinds.keys().next().value!);
  kinds.set(view.reference.sha256, pdf ? "pdf" : "other");
  if (pdf) await rememberPdf(view.reference.sha256, got.bytes);
  return { ok: true, bytes: got.bytes, pdf };
}
