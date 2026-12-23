import { originFor } from "@codefox/shared/apps/registry.ts";
import { firstResponseDueAt } from "@/common/business-days";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { mintIntakeToken } from "./intake-token";

/**
 * Resolved here because the portal's import boundary allows its pages neither the settings registry nor
 * the suite app registry, and because those carry the vendor's name, which a partner's screen must never
 * show.
 */

interface PartnerIntake {
  /** Already carrying the signed identity of who is submitting. */
  src: string;
  /** When the first-response task will be due: the date the page promises. */
  dueAt: Date;
}

export async function partnerIntakeEnabled(db: DbOrTx): Promise<boolean> {
  return Boolean((await getSettings(db)).partnerLeadForm) && intakeBlocker() === null;
}

/**
 * Null when nothing stops it. Asked by the portal's gate and the programme settings alike, so the screen
 * cannot tell an admin partners see a page the portal does not draw. `forms_origin`: nowhere to frame the
 * form from. `website_secret`: uploads arrive through /api/webhooks/website, which answers 503 without
 * WEBSITE_WEBHOOK_SECRET.
 */
export function intakeBlocker(): "forms_origin" | "website_secret" | null {
  if (!formsOrigin()) return "forms_origin";
  if (!features.websiteWebhook()) return "website_secret";
  return null;
}

/**
 * `PAMPAS_ORIGIN`, else the forms host under `CODEFOX_APEX`. With neither, a configured form key still
 * shows nobody the page.
 */
function formsOrigin(): string | null {
  return originFor("pampas", process.env);
}

/**
 * Read from Pampas's public definition before the key is saved: a form without the hidden
 * `submission_token` field credits no partner, and a key with no published form shows a broken page. When
 * Pampas is not reached, or the form is behind a password, the key saves.
 */
export async function partnerFormRefusal(key: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const origin = formsOrigin();
  if (!key || !origin) return null;
  let res: Response;
  try {
    res = await fetcher(`${origin}/api/public/forms/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(5_000), cache: "no-store" });
  } catch {
    return null;
  }
  if (res.status === 404) return `Pampas has no published form "${key}". Publish it there first, or check the key.`;
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { definition?: { hiddenFields?: unknown } } | null;
  const hidden = body?.definition?.hiddenFields;
  if (!Array.isArray(hidden) || hidden.includes("submission_token")) return null;
  return `The Pampas form "${key}" has no hidden submission_token field, so its leads would reach Fennec with no partner credited. Add that hidden field to the form in Pampas (the Partner referral form, partner-lead, has it), then save again.`;
}

/**
 * Null when the screen does not exist here: no form configured, no forms origin, or no website secret. Not
 * an error.
 */
export async function partnerIntake(
  db: DbOrTx,
  session: { partnerId: string; partnerUserId: string },
  now = new Date(),
): Promise<PartnerIntake | null> {
  const { partnerLeadForm, firstResponseBusinessDays } = await getSettings(db);
  const origin = formsOrigin();
  if (!partnerLeadForm || !origin || intakeBlocker()) return null;

  // Minted server side from the session, never from a query parameter the partner could edit; see
  // `intake-token.ts`.
  const token = mintIntakeToken(session, now);
  return {
    src: `${origin}/f/${encodeURIComponent(partnerLeadForm)}?embed=1&submission_token=${encodeURIComponent(token)}`,
    // The team's reply window, which is what the portal promises the partner.
    dueAt: firstResponseDueAt(now, undefined, firstResponseBusinessDays),
  };
}
