/**
 * A "sign a document in Corsac" step on its room's Gate tab: what it is set to, where its
 * documents stand as Corsac last said, what keeps everyone out, and whether the owner can send a new one.
 * Reads only what the view prepared; the owner's screen asks Corsac nothing.
 */
import type { PreparedDocuments } from "@/lib/rooms/gate/steps/corsac-sign";
import type { OpensFor } from "@/lib/db/schema";
import { NOT_CONNECTED_NOTICE } from "@/lib/rooms/gate/words";
import type { CorsacSignConfig } from "./config";
import { CLOSED, STATUS_WORDS } from "./words";

export interface CorsacCard {
  summary: string;
  warning: string | null;
  /** A document of the step will not be signed (or none was made): the owner may send a new one. */
  resendable: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Where one document stands: Library's word while it is being made or was refused, Corsac's once sent. */
const standing = (d: PreparedDocuments["docs"][number]): string => (d.done ? "completed" : d.doc.status === "sent" ? (d.why ?? "pending") : d.doc.status);

export function corsacCard(config: CorsacSignConfig, prepared: PreparedDocuments | null, opensFor: OpensFor, connected: boolean): CorsacCard {
  if (!connected) return { summary: "A document signed in Corsac.", warning: NOT_CONNECTED_NOTICE, resendable: false };
  const d = config.document;
  if (!d) return { summary: "A document signed in Corsac.", warning: "No template is chosen yet: edit it, or nobody gets past this step.", resendable: false };
  const docs = prepared?.docs ?? [];
  const what = `${d.templateTitle}${d.testMode ? " (a test template in Corsac)" : ""}`;
  if (opensFor === "everyone") {
    const doc = docs.find((x) => x.doc.inviteeId === null);
    const who = doc?.doc.signatoryName ?? prepared?.signatory?.name ?? "the signatory";
    const at = doc ? standing(doc) : null;
    const nominated = doc?.doc.nominatedBy ? " (named by an invitee)" : "";
    const summary = `${what}. ${who}${nominated} signs for everyone, as "${d.signatoryRole}".${at ? ` The document is ${STATUS_WORDS[at] ?? at}.` : ""}`;
    if (!doc) return { summary, warning: "No document has been sent: send one, or nobody gets past this step.", resendable: true };
    if (CLOSED.has(at!)) return { summary, warning: `The document was ${STATUS_WORDS[at!] ?? at}${doc.doc.lastError ? `: ${doc.doc.lastError}` : ""}. Send a new one, or nobody gets past this step.`, resendable: true };
    return { summary, warning: null, resendable: false };
  }
  const signed = docs.filter((x) => x.done).length;
  const closed = docs.filter((x) => !x.done && CLOSED.has(standing(x)));
  const summary = `${what}. Each person signs their own, as "${d.signatoryRole}": ${plural(docs.length, "document", "documents")} asked for, ${signed} signed.`;
  return closed.length
    ? { summary, warning: `${plural(closed.length, "document", "documents")} will not be signed (voided, declined, expired or refused in Corsac). Send new ones to let those people through.`, resendable: true }
    : { summary, warning: null, resendable: false };
}
