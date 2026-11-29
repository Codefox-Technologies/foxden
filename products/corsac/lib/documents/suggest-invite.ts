import { llmClient } from "@/lib/ai/client";
import { meteredLlmClient } from "@/lib/ai/usage";
import { orgName } from "@/lib/config/org";
import type { DbOrTx } from "@/lib/db/client";
import { suggestInvite, type InviteSuggestion } from "@/lib/documents/invite-suggestion";
import { getDocumentDetail } from "@/lib/documents/queries";

/**
 * The Send panel's "Suggest" for one document: the context the model may see (title, signers in order, ordering,
 * deadline; never the PDF, `invite-suggestion.ts`) read from the document, and the call metered to the person behind
 * it. Shared by `suggestInviteAction` and the `suggest_invite` tool, so both ask the same question.
 *
 * Undefined when the document is gone; null when no gateway is configured. Nothing is written: the sender decides.
 * Throws what the client throws (the playground's `AiDailyLimitError`, a gateway failure), for the caller to word.
 */
export async function suggestInviteFor(
  dbx: DbOrTx,
  docId: string,
  userId: string,
): Promise<InviteSuggestion | null | undefined> {
  const detail = await getDocumentDetail(dbx, docId);
  if (!detail) return undefined;
  const signers = detail.recipients
    .filter((r) => r.role === "signer")
    .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
    .map((r) => r.name);
  return suggestInvite(
    {
      orgName: orgName(),
      title: detail.doc.title,
      signers,
      ordering: detail.doc.ordering === "sequential" ? "sequential" : "parallel",
      expiresAt: detail.doc.expiresAt ?? null,
    },
    meteredLlmClient(llmClient(), userId, dbx),
  );
}
