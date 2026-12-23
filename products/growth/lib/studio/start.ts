import { and, eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, studioDrafts } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import { DRAFT_REFUSE } from "./words";

/**
 * Only the person the draft was made for may use it, and only while it is ready. Imports nothing of the campaigns'
 * own, so `lib/campaigns/campaigns.ts` can import it.
 */
export async function studioStart(
  dbx: DbOrTx,
  by: Pick<User, "id">,
  draftId: string,
  subjectIndex?: number,
): Promise<Refused | { name: string; document: EmailDocument; subject: string; senderId?: string | null; topicId?: string | null; audience?: (typeof campaigns.$inferSelect)["audience"]; segmentId?: string | null }> {
  const [draft] = await dbx.select().from(studioDrafts).where(and(eq(studioDrafts.id, draftId), eq(studioDrafts.madeFor, by.id))).limit(1);
  if (!draft) return { error: DRAFT_REFUSE.notFound };
  if (draft.state !== "ready") return { error: draft.state === "used" ? DRAFT_REFUSE.used : DRAFT_REFUSE.discarded };
  if (draft.kind !== "email" || !draft.document) return { error: DRAFT_REFUSE.kind(draft.kind) };
  const n = subjectIndex ?? 1;
  if (draft.subjects.length && (!Number.isInteger(n) || n < 1 || n > draft.subjects.length)) return { error: DRAFT_REFUSE.subject(draft.subjects.length) };
  const chosen = draft.subjects[n - 1];
  const email = draft.document;
  const document: EmailDocument = chosen ? { ...email, settings: { ...email.settings, preheader: chosen.preview } } : email;
  const out = { name: draft.name, document, subject: chosen?.subject ?? "" };
  if (draft.startFrom?.kind !== "campaign") return out;
  const [past] = await dbx.select({ senderId: campaigns.senderId, topicId: campaigns.topicId, audience: campaigns.audience, segmentId: campaigns.segmentId }).from(campaigns).where(eq(campaigns.id, draft.startFrom.id)).limit(1);
  return past ? { ...out, ...past } : out;
}
