/**
 * Done on Corsac's completion and undone by a void, a decline or an expiry, even when that event is lost.
 * Only the signatory's verified visit is given the link to sign; everyone else waits on them by name.
 * While Corsac is not connected the step is locked and nothing is asked.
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
  docs: Awaited<ReturnType<typeof liveDocuments>>;
  signatory: { id: string; name: string } | null;
}

export const corsacSign: GateStepKind<CorsacSignConfig, PreparedDocuments> = {
  kind: "corsac-sign",
  label: "Sign a document in Corsac",
  describe: "A document made from a template the organisation shares in Signatures (an NDA, an MSA, a data processing agreement), signed there.",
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
