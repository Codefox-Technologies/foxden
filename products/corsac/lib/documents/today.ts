import type { TodayAsk, TodayEntry } from "@codefox/shared/contracts/today.ts";
import { db } from "@/lib/db/client";
import { suiteReader } from "@/lib/suite-read/person";
import { listDocumentsWithRecipients } from "./queries";
import { lookupSenderName } from "./service";
import { viewerSigningRow } from "./viewer-turn";

/** A viewer only reads. */
const ASKED = ["signer", "approver"] as const;

/**
 * Only documents the Documents list shows them. One sent to their address that they may not open here is left
 * out, and no signing link leaves by this door. The deadline is when the document expires, not when they owe
 * it, so each says since when it waits.
 */
export async function signaturesToday({ user }: TodayAsk): Promise<{ items: TodayEntry[] }> {
  const person = await suiteReader(db, user);
  if (!person || person.kind !== "person") return { items: [] };
  const docs = await listDocumentsWithRecipients(db, { kind: "document", viewer: { id: person.id, role: person.role, email: person.email }, asked: person.email });
  const items = await Promise.all(docs.map(async (doc): Promise<TodayEntry[]> => {
    const mine = doc.status === "pending" ? viewerSigningRow(doc.recipients, person.email, ASKED) : null;
    if (!mine) return [];
    const approve = mine.role === "approver";
    return [{
      id: doc.id, kind: approve ? "approval" : "signature", title: `${approve ? "Approve" : "Sign"} ${doc.title}`,
      detail: doc.ownerId === person.id ? null : `From ${await lookupSenderName(db, doc.ownerId)}`,
      at: null, due: null, since: mine.sentAt!.toISOString(), href: `/documents/${doc.id}`,
    }];
  }));
  return { items: items.flat() };
}
