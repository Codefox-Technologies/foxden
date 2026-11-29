/**
 * Sign a document in Corsac (design §11.4): a document made from any template the
 * organisation shares in Corsac (an NDA, an MSA, a data processing agreement), prefilled from the room,
 * its client and the signatory, sent with the organisation service identity's key, done on Corsac's
 * completion and undone by a void, a decline or an expiry, even when that event is lost.
 *
 * - **Whom it opens the room for** (founder): everyone, once the invitee the step names signs
 *   (the default), or each person, who then signs their own.
 * - **Who sees what.** Only the signatory takes the step; everyone else waits on them by name. Only the
 *   signatory's verified visit is given the link to sign (lib/integrations/corsac/visitor.ts).
 * - **Passing it on** is Corsac's own delegation by the signatory (on unless the owner turns it off);
 *   letting another invitee name a different signatory is the owner's option, off by default.
 * - **Its state** is a source's (`gate_states`): Corsac's webhooks (lib/integrations/corsac/webhook.ts)
 *   and the engine's reconciliation reading the document (../../../integrations/corsac/reconcile.ts).
 *
 * While Corsac is not connected (`CORSAC_ORIGIN` and `CORSAC_API_KEY`) it is locked "not connected" and
 * nothing is asked; saved without a document (before Corsac was connected), it is not ready.
 */
import { and, eq, inArray } from "drizzle-orm";
import { invitees } from "@/lib/db/schema";
import { connection } from "@/lib/integrations/corsac/client";
import { configureCorsacSign, corsacSignSchema, type CorsacSignConfig } from "@/lib/integrations/corsac/config";
import { documentsRemoved, documentsSaved, liveDocuments } from "@/lib/integrations/corsac/documents";
import { corsacSource } from "@/lib/integrations/corsac/reconcile";
import { sourceState, type GateStepKind } from "./step";

export type { CorsacSignConfig };

export interface PreparedDocuments {
  /** The step's live documents, with the state Corsac last gave each (as of the last confirmation). */
  docs: Awaited<ReturnType<typeof liveDocuments>>;
  /** The invitee the step names to sign for everyone, if it names one. */
  signatory: { id: string; name: string } | null;
}

export const corsacSign: GateStepKind<CorsacSignConfig, PreparedDocuments> = {
  kind: "corsac-sign",
  label: "Sign a document in Corsac",
  describe: "A document made from a template the organisation shares in Corsac (an NDA, an MSA, a data processing agreement), signed there.",
  title: "Sign the document",
  opensFor: { default: "everyone", choices: ["everyone", "each_person"] },
  connected: () => connection() !== null,
  source: corsacSource,
  schema: corsacSignSchema,
  configure: configureCorsacSign,
  saved: documentsSaved,
  removed: documentsRemoved,
  async prepare(db, room, step, config) {
    const docs = await liveDocuments(db, [step.id]);
    const id = config.document?.signatoryId ?? null;
    const [named] = id ? await db.select({ id: invitees.id, name: invitees.name }).from(invitees).where(and(eq(invitees.organisationId, room.organisationId), inArray(invitees.id, [id]))) : [];
    return { docs, signatory: named ?? null };
  },
  evaluate({ step, config, prepared, invitee, records }) {
    if (!config.document) return { state: "locked", why: "not-ready" };
    const state = sourceState(records, step, invitee.id);
    if (state?.done) return { state: "done", at: state.sourceAt };
    if (step.opensFor === "each_person") return { state: "todo" };
    const doc = prepared.docs.find((d) => d.doc.inviteeId === null)?.doc;
    const signs = doc ? doc.signatoryInviteeId : config.document.signatoryId;
    if (signs === invitee.id) return { state: "todo" };
    return { state: "waiting", on: doc?.signatoryName ?? prepared.signatory?.name ?? null };
  },
};
