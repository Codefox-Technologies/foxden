/**
 * The deal's own document, from Fennec (design §11.4): in a room linked to a Fennec
 * deal (`rooms.fennec_deal_id`), the step follows a document already on the deal, of the kind its owner
 * chooses from the deal's pipeline (an NDA), signed however Fennec recorded it, so a deal never carries
 * two. Fennec decides: a completed paper of that kind, or a live `<kind>_signed` milestone where the
 * deal's pipeline lists that step (a document signed on the client's own paper, marked by hand). A void
 * locks the room again, including one Fennec never heard of, since Fennec asks Corsac again before it
 * answers.
 *
 * - **Connected** while the Fennec pair is set (`fennecPeer()`); a room with no deal keeps it locked "not
 *   connected", and one with no kind chosen "not ready".
 * - **Its source** is Fennec's signed lookup of the document's state (lib/integrations/fennec/lookup.ts),
 *   read on the gate's schedule and before a gated item after any gap, giving up when the budget's signal
 *   aborts; Fennec unreachable is "unavailable", locked. Each read also keeps what the step needs to say
 *   whom it waits on (`fennec_gate_documents`): the kind's word, the signatory, the paper's state.
 * - **Whom it opens the room for** (founder): everyone once the signatory signs, by default; or
 *   each person, in which case only the person who signed it themselves is through.
 * - **The signing link goes only to the signatory**, and only through Fennec's outsider-delivery decision
 *   (`askSigningLink`), which also wants their address proved by a code in this room. Library asks for it
 *   only for the signatory, hands it to them at once, and keeps nothing.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod/v3";
import { fennecPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { fennecGateDocuments, invitees } from "@/lib/db/schema";
import { askSigningLink, LOOKUP_WORDS, readDeal, readDealDocument } from "@/lib/integrations/fennec/lookup";
import { normaliseAddress } from "@/lib/outsiders/verify";
import { RoomRefusal, type RoomRow } from "@/lib/rooms/rooms";
import { sourceState, type GateStepKind, type SourceAdapter, type StepRow } from "./step";
import { wordingFrom, wordingShape } from "./wording";

const KIND = /^[a-z0-9][a-z0-9_-]{0,79}$/;

const schema = z.object({
  ...wordingShape,
  /** The pipeline's paper kind it follows, by its key (`nda`); unset until chosen. */
  kind: z.string().regex(KIND).optional(),
});

export type DealDocumentConfig = z.infer<typeof schema>;
export type GateDocumentRow = typeof fennecGateDocuments.$inferSelect;
export type PreparedDealDocument = { dealId: string | null; doc: GateDocumentRow | null };

/** The name `gate_events` and `gate_states` record for Fennec. */
export const FENNEC_SOURCE = "fennec";

const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** What a read keeps of the deal's document for the words around the step. */
async function keep(db: DbOrTx, room: RoomRow, step: StepRow, kind: string, doc: { kind: { label: string } | null; signedStep: string; milestoneListed: boolean; signatory: { name: string; email: string | null } | null; paper: { status: string } | null }) {
  const values = {
    organisationId: room.organisationId,
    stepId: step.id,
    roomId: room.id,
    dealId: room.fennecDealId!,
    kind,
    kindLabel: doc.kind?.label ?? null,
    signedStep: doc.signedStep,
    milestoneListed: doc.milestoneListed,
    signatoryName: doc.signatory?.name ?? null,
    signatoryEmail: doc.signatory?.email ? lower(doc.signatory.email) : null,
    paperStatus: doc.paper?.status ?? null,
    readAt: new Date(),
  };
  await db.insert(fennecGateDocuments).values(values).onConflictDoUpdate({ target: [fennecGateDocuments.organisationId, fennecGateDocuments.stepId], set: values });
}

export const fennecDocumentSource: SourceAdapter = {
  name: FENNEC_SOURCE,
  async read({ db, room, step, inviteeId, signal }) {
    const parsed = schema.safeParse(step.config);
    if (!room.fennecDealId || !parsed.success || !parsed.data.kind) return { done: false, why: "no-deal" };
    const kind = parsed.data.kind;
    const got = await readDealDocument(room.organisationId, room.fennecDealId, kind, { signal });
    if (!got.ok) throw new Error(LOOKUP_WORDS[got.why]);
    if (!got.answer.found) return { done: false, why: "no such deal in Fennec" };
    const doc = got.answer.document;
    await keep(db, room, step, kind, doc);
    let mine = true;
    if (inviteeId) {
      // Each person: only the one who signed it is through.
      const [who] = await db.select({ email: invitees.email }).from(invitees).where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.id, inviteeId)));
      mine = !!who && !!doc.signatory?.email && lower(who.email) === lower(doc.signatory.email);
    }
    const why = doc.signed ? `signed (${doc.how === "milestone" ? "marked on the deal" : "paper completed"})` : doc.paper ? `paper ${doc.paper.status}` : "not signed";
    return { done: doc.signed && mine, why, ref: doc.ref };
  },
};

export const dealDocument: GateStepKind<DealDocumentConfig, PreparedDealDocument> = {
  kind: "deal-document",
  label: "The deal's own document, from Fennec",
  describe: "A document already on this room's Fennec deal, signed however Fennec recorded it, so a deal never carries two.",
  title: "Sign the deal's document",
  opensFor: { default: "everyone", choices: ["everyone", "each_person"] },
  connected: () => fennecPeer() !== null,
  source: fennecDocumentSource,
  schema,
  async configure(raw, { room }) {
    const kind = lower(raw.kind);
    if (kind && !KIND.test(kind)) throw new RoomRefusal("Choose one of the deal's documents.");
    // With the deal readable, only a kind its pipeline lists; otherwise the key as typed, or none yet.
    if (room.fennecDealId && fennecPeer()) {
      const deal = await readDeal(room.organisationId, room.fennecDealId);
      if (deal.ok && deal.answer.found) {
        const offered = deal.answer.deal.documents;
        if (!kind) throw new RoomRefusal(offered.length ? "Choose which of the deal's documents it follows." : "This deal's pipeline lists no paper kinds in Fennec yet. Add one there (Edit list beside its Agreements), then choose it here.");
        if (!offered.some((d) => d.kind === kind)) throw new RoomRefusal(`This deal's pipeline has no "${kind}" document. Choose one of: ${offered.map((d) => d.label).join(", ")}.`);
      }
    }
    return { ...wordingFrom(raw), ...(kind ? { kind } : {}) };
  },
  async prepare(db, room, step) {
    const [doc] = await db.select().from(fennecGateDocuments).where(and(eq(fennecGateDocuments.organisationId, room.organisationId), eq(fennecGateDocuments.stepId, step.id)));
    return { dealId: room.fennecDealId, doc: doc ?? null };
  },
  evaluate({ step, config, prepared, invitee, records }) {
    if (!prepared.dealId) return { state: "locked", why: "not-connected" };
    if (!config.kind) return { state: "locked", why: "not-ready" };
    const st = sourceState(records, step, invitee.id);
    if (st?.done) return { state: "done", at: st.sourceAt };
    const doc = prepared.doc;
    // Never read from Fennec yet: whom it waits on is not known, so it is "not confirmed yet", never "waiting on someone else".
    if (!doc) return { state: "locked", why: "unconfirmed" };
    const signatory = !!doc.signatoryEmail && lower(invitee.email) === doc.signatoryEmail;
    // The signatory signs while it is out for signature; everyone else waits on them.
    if (signatory && doc.paperStatus === "sent") return { state: "todo" };
    return { state: "waiting", on: signatory ? null : doc.signatoryName };
  },
};

export type SigningLink = { ok: true; url: string } | { ok: false; message: string };

/**
 * The signing link for the person taking this step, from Fennec, if it is theirs: Library asks only for
 * the deal's signatory, says whether a code proved their address in this room (`proved`, the address it
 * proved), and Fennec decides. The URL is handed straight to them and never kept.
 */
export async function signingLink(
  room: RoomRow,
  step: { step: StepRow; config: unknown; prepared: unknown },
  invitee: { email: string },
  proved: string | null,
): Promise<SigningLink> {
  const config = step.config as DealDocumentConfig;
  const { doc } = step.prepared as PreparedDealDocument;
  const email = lower(invitee.email);
  if (!room.fennecDealId || !config.kind || !doc) return { ok: false, message: "This document cannot be signed from here yet." };
  if (!doc.signatoryEmail || email !== doc.signatoryEmail) return { ok: false, message: `This document is for ${doc.signatoryName ?? "someone else"} to sign.` };
  const answer = await askSigningLink({
    organisationId: room.organisationId,
    dealId: room.fennecDealId,
    kind: config.kind,
    outsider: { email, verified: !!proved && normaliseAddress(proved) === email },
    room: { id: room.id, name: room.name },
  });
  if ("allow" in answer) return { ok: true, url: answer.url };
  const said: Partial<Record<typeof answer.reason, string>> = {
    unverified: "Your address has not been checked in this room yet, so the signing link cannot be handed to you here.",
    not_signatory: `This document is for ${doc.signatoryName ?? "someone else"} to sign.`,
    not_out_for_signature: "This document is not out for signature right now.",
    unavailable: "The signing link could not be fetched just now. Try again in a minute.",
  };
  return { ok: false, message: said[answer.reason] ?? "This document cannot be signed from here right now." };
}
