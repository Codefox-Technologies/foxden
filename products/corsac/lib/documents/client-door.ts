import type { DoorHolds, DoorHoldsAnswer, DoorOpen, DoorOpenAnswer } from "@codefox/shared/suite/client-door-messages.ts";
import { DOOR_HOLDS_MAX } from "@codefox/shared/suite/client-door-messages.ts";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { documents, recipients } from "@/lib/db/schema";
import { deriveStatus } from "@/lib/lifecycle";
import { latestRevision } from "@/lib/seal/verify";
import { getInstanceSettings } from "@/lib/settings";
import { lookupSenderName } from "./service";
import { viewerSigningRow } from "./viewer-turn";
import { visibilityOf } from "./visibility";

/**
 * What waits on somebody at a client, and what they signed, for the client door Library keeps. Library has seen a code
 * reach the address; what they may have is decided here, by being a recipient at it. The signing link is given only for
 * a turn that is theirs now, and the signing page asks whatever the sender chose to ask.
 */
const ASKED = ["signer", "approver"] as const;

async function theirs(dbx: DbOrTx, email: string, documentId?: string) {
  const mine = dbx.select({ id: recipients.documentId }).from(recipients).where(sql`lower(${recipients.email}) = ${email.toLowerCase()}`);
  const docs = await dbx
    .select()
    .from(documents)
    .where(and(inArray(documents.id, mine), eq(documents.kind, "document"), isNull(documents.deletedAt), ...(documentId ? [eq(documents.id, documentId)] : []), sql`${documents.sentAt} IS NOT NULL`))
    .orderBy(desc(documents.sentAt), desc(documents.id))
    .limit(200);
  const rows = docs.length ? await dbx.select().from(recipients).where(inArray(recipients.documentId, docs.map((d) => d.id))) : [];
  return docs.map((doc) => ({ doc, status: deriveStatus(doc), turn: viewerSigningRow(rows.filter((r) => r.documentId === doc.id), email, ASKED) }));
}

export async function heldForClient(dbx: DbOrTx, { email }: DoorHolds): Promise<DoorHoldsAnswer> {
  const all = await theirs(dbx, email);
  const from = async (ownerId: string | null) => `From ${await lookupSenderName(dbx, ownerId)}`.slice(0, 300);
  const waiting = all.filter((d) => d.status === "pending" && d.turn).slice(0, DOOR_HOLDS_MAX).reverse();
  // The signed copy leaves by the rule a room's visitor meets (lib/library/delivery.ts), which decides again when it is fetched.
  const signed = (await getInstanceSettings(dbx)).libraryRoomDelivery === "never" ? [] : all.filter((d) => d.status === "completed" && visibilityOf(d.doc) !== "private").slice(0, DOOR_HOLDS_MAX);
  const copies = await Promise.all(signed.map(async ({ doc }) => {
    const sealed = await latestRevision(dbx, doc.id);
    return sealed ? [{ id: doc.id, title: doc.title || "Untitled", detail: await from(doc.ownerId), sha256: sealed.sha256 }] : [];
  }));
  return {
    waiting: await Promise.all(waiting.map(async ({ doc, turn }) => ({ id: doc.id, title: doc.title || "Untitled", detail: await from(doc.ownerId), act: turn!.role === "approver" ? ("approve" as const) : ("sign" as const) }))),
    shared: copies.flat(),
  };
}

export async function openForClient(dbx: DbOrTx, ask: DoorOpen): Promise<DoorOpenAnswer> {
  if (ask.what !== "waiting") return { state: "gone" };
  const [found] = await theirs(dbx, ask.email, ask.id);
  const token = found?.status === "pending" ? found.turn?.signingToken : null;
  return token ? { state: "open", url: `${env().BASE_URL.replace(/\/+$/, "")}/sign/${token}` } : { state: "gone" };
}
