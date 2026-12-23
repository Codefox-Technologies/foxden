import { ProviderSendError } from "@codefox/shared/email/provider-error.ts";
import { normalizeEmail, isEmail } from "@/lib/audience/email";
import { suppressAddresses } from "@/lib/audience/suppressions";
import { writeAudit } from "@/lib/audit/write";
import type { Db } from "@/lib/db/client";
import { nudgeFennec } from "@/lib/fennec/report";
import { logReport } from "./log";

export const POSTMARK_INACTIVE = "Postmark: will not send to this address: it bounced, complained or unsubscribed there before";

/**
 * Postmark's 406 (an inactive recipient) puts the address on the do-not-mail list as bounced. Every other refusal is
 * the row's own failure only.
 */
export async function afterRefusedAtSend(db: Db, err: unknown, at: { address: string; campaignId: string; contactId: string; serviceId: string; now: Date }): Promise<void> {
  if (!(err instanceof ProviderSendError) || err.provider !== "postmark" || err.code !== "406" || !isEmail(at.address)) return;
  const address = normalizeEmail(at.address);
  await db.transaction(async (tx) => {
    const fresh = await logReport(tx, {
      source: "postmark",
      deliveryKey: `postmark-406:${at.campaignId}:${at.contactId}`,
      kind: "hard",
      address,
      code: "406",
      detail: err.providerMessage,
      matched: "campaign",
      campaignId: at.campaignId,
      contactId: at.contactId,
      action: "do_not_mail",
      reportedAt: at.now,
      serviceId: at.serviceId,
      mailboxId: null,
    });
    if (!fresh) return;
    const added = await suppressAddresses(tx, [{ normalizedEmail: address, reason: "bounced", source: "provider", note: POSTMARK_INACTIVE }]);
    if (added.length > 0) {
      await writeAudit(tx, { actor: { type: "system" }, action: "mail.bounced", targetType: "suppression", meta: { count: added.length, source: "postmark" } });
      await nudgeFennec(tx, "bounced");
    }
  });
}
