/**
 * A room's reference at each view (design §11.1 and §14): a document another product keeps,
 * pinned to one version and its SHA-256, which the room shows without ever holding a copy.
 *
 * - **The source decides, every view.** Fennec is asked over the existing pair (`askDocumentView`), Corsac over its
 *   door (`askSignedDocumentView`), each with the visitor's address and whether a code proved it in this room. A
 *   refusal, a timeout or an answer that does not parse is a no (the outsider-delivery contract reads all three as a
 *   deny), and Library never guesses past it.
 * - **The bytes are checked, then forgotten.** On an allow, Library's server alone fetches the URL the source gave
 *   (only that document's file on the source's own origin, signed with the pair's secret) and checks the bytes
 *   against the pinned SHA-256 before a byte leaves (`changed` if they no longer match). They are held in memory for
 *   the one response and never written to the file store. The URL is a bearer credential and is never kept.
 * - **A refusal reads two ways.** The visitor sees one neutral line ({@link REFERENCE_UNAVAILABLE}); the room's owner
 *   sees why, as the source's code ({@link REFUSAL_WORDS}), kept as a `reference.refused` room event on the visit.
 */
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import { corsacLibraryFilePath } from "@codefox/shared/contracts/library-corsac.ts";
import { fennecDocumentFilePath } from "@codefox/shared/contracts/library-fennec.ts";
import { denyOutsider, type OutsiderDeliveryAnswer, type OutsiderDenial } from "@codefox/shared/contracts/outsider-delivery.ts";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { corsacDoor, fennecPeer, suiteLimits } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomEvents, visits } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { askSignedDocumentView } from "@/lib/integrations/corsac/door";
import { askDocumentView } from "@/lib/integrations/fennec/lookup";
import { count } from "@/lib/ops/counters";
import type { Reference } from "@/lib/rooms/deliver";
import { provedAddress, type Taker } from "@/lib/rooms/gate/visit";

/** All a visitor is ever told of a refusal, whatever it was. */
export const REFERENCE_UNAVAILABLE = "This document is not available just now";

/** The event a refusal is kept as, for the room's owner. */
export const REFUSED_EVENT = "reference.refused";

/** Why the source said no, in the words the room's owner reads beside the code. */
export const REFUSAL_WORDS: Record<OutsiderDenial, string> = {
  unreadable: "The request or the answer could not be read.",
  unverified: "The visitor's address has not been checked with a code in this room.",
  not_signatory: "It is for someone else.",
  not_out_for_signature: "It is not out for signature.",
  not_found: "The source no longer has this document or this version of it.",
  unavailable: "The source did not answer in time, or could not hand it over just now.",
  not_configured: "This Vulpes is not paired with the source for documents, or the source is not set up for them.",
  expired: "The source's allow ran out before it was used.",
  not_deliverable: "The source does not let it go outside: internal, confidential, withdrawn, private or voided.",
  not_recipient: "The source gives it only to the people it lets have it (Corsac: by default, the document's own recipients), and this visitor is not one.",
  changed: "It is no longer the version this room pinned: its SHA-256 has moved (for Corsac, a later sealed revision). Take it out and add it again to show the new one.",
};

export type ReferenceAnswer = { ok: true; url: string } | { ok: false; code: OutsiderDenial };

function tally(answer: OutsiderDeliveryAnswer): void {
  if ("allow" in answer) count("room_reference.allowed");
  else if (answer.reason === "changed") count("room_reference.changed");
  else if (answer.reason === "unavailable") count("room_reference.unanswered");
  else count("room_reference.denied");
}

/** The source's answer for this visitor now. Every view asks; nothing of it is kept but a refusal's code. */
export async function askReference(db: DbOrTx, who: Taker, reference: Reference): Promise<ReferenceAnswer> {
  count("room_reference.views");
  const email = who.invitee.email.trim().toLowerCase();
  const proved = await provedAddress(db, who);
  const outsider = { email, verified: !!proved && proved.trim().toLowerCase() === email };
  const room = { id: who.room.id, name: who.room.name };
  const timeoutMs = suiteLimits().timeoutMs;
  const answer =
    reference.app === "fennec"
      ? reference.versionId
        ? await askDocumentView({ organisationId: who.room.organisationId, documentId: reference.id, versionId: reference.versionId, sha256: reference.sha256, outsider, room }, { timeoutMs })
        : denyOutsider("unreadable")
      : await askSignedDocumentView({ organisationId: who.room.organisationId, documentId: reference.id, sha256: reference.sha256, outsider, room }, { timeoutMs });
  tally(answer);
  return "allow" in answer ? { ok: true, url: answer.url } : { ok: false, code: answer.reason };
}

export type Fetched = { ok: true; bytes: Uint8Array } | { ok: false; code: OutsiderDenial };

/**
 * The bytes an allow points at, fetched by Library's server and checked against the pinned SHA-256. Only the
 * reference's own file on the source's own origin is fetched (`fetchFile` pins the origin and never follows a
 * redirect), signed with the pair's secret. Never stored.
 */
export async function fetchReference(organisationId: string, reference: Reference, url: string): Promise<Fetched> {
  const peer = reference.app === "fennec" ? fennecPeer() : corsacDoor();
  if (!peer) return { ok: false, code: "not_configured" };
  const path = reference.app === "fennec" ? fennecDocumentFilePath(reference.versionId ?? "") : corsacLibraryFilePath(reference.id);
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return { ok: false, code: "unreadable" };
  }
  if (at.pathname !== path) return { ok: false, code: "unreadable" };
  const got = await fetchFile({
    ref: { orgId: organisationId, app: reference.app, objectId: reference.versionId ?? reference.id, filename: reference.title, contentType: "application/octet-stream", bytes: 0, sha256: reference.sha256, href: url },
    app: "library",
    secret: peer.secret,
    origin: peer.origin,
  });
  if (got.ok) return { ok: true, bytes: got.bytes };
  if (got.code === "hash_mismatch") {
    count("room_reference.changed");
    return { ok: false, code: "changed" };
  }
  if (got.code === "origin_mismatch") return { ok: false, code: "unreadable" };
  count("room_reference.unanswered");
  return { ok: false, code: "unavailable" };
}

/** Keeps a refusal's code for the room's owner, on the visit still open if there is one (so retention takes it with the visit). */
export async function recordRefusal(db: DbOrTx, at: { organisationId: string; roomId: string; inviteeId: string; itemId: string }, code: OutsiderDenial): Promise<void> {
  const [open] = await db.select({ id: visits.id }).from(visits).where(and(eq(visits.inviteeId, at.inviteeId), isNull(visits.endedAt))).orderBy(desc(visits.lastBeatAt)).limit(1);
  await db.insert(roomEvents).values({ id: newId("rev"), organisationId: at.organisationId, roomId: at.roomId, inviteeId: at.inviteeId, itemId: at.itemId, visitId: open?.id ?? null, kind: REFUSED_EVENT, data: { code } });
}

export interface Refusal {
  code: OutsiderDenial;
  words: string;
  at: Date;
  /** The invitee it was for, by name. */
  for: string | null;
}

/** Each item's latest refusal, for the owner's screens. */
export async function latestRefusals(db: DbOrTx, organisationId: string, itemIds: string[]): Promise<Map<string, Refusal>> {
  const out = new Map<string, Refusal>();
  if (!itemIds.length) return out;
  const rows = await db
    .selectDistinctOn([roomEvents.itemId], { itemId: roomEvents.itemId, data: roomEvents.data, at: roomEvents.at, name: invitees.name })
    .from(roomEvents)
    .leftJoin(invitees, and(eq(invitees.organisationId, roomEvents.organisationId), eq(invitees.id, roomEvents.inviteeId)))
    .where(and(eq(roomEvents.organisationId, organisationId), inArray(roomEvents.itemId, itemIds), eq(roomEvents.kind, REFUSED_EVENT)))
    .orderBy(roomEvents.itemId, desc(roomEvents.at));
  for (const r of rows) {
    const code = r.data?.code as OutsiderDenial | undefined;
    if (!r.itemId || !code || !(code in REFUSAL_WORDS)) continue;
    out.set(r.itemId, { code, words: REFUSAL_WORDS[code], at: r.at, for: r.name });
  }
  return out;
}
