import { originFor } from "@codefox/shared/apps/registry.ts";
import { firstResponseDueAt } from "@/common/business-days";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { mintIntakeToken } from "./intake-token";

/**
 * Everything the Upload-a-lead screen needs, resolved on this side of the
 * portal's import boundary (Phase 2, P-2).
 *
 * The page could read the settings registry and the suite app registry itself,
 * but the portal's import boundary allows neither. The boundary exists
 * because nothing else stops a portal page importing
 * `modules/deals` and rendering whatever it likes, and a list that grows
 * whenever a page finds it inconvenient is not a boundary.
 *
 * There is a second reason, and it is the one that would have shipped: the
 * suite registry's module specifier and the forms origin it builds both contain
 * the VENDOR's name, and the portal is a screen a client's partner sees. The
 * whole tree must never name it. A page is not the place to learn that.
 */

export interface PartnerIntake {
  /** The hosted form, already carrying the signed identity of who is submitting. */
  src: string;
  /** When the first-response task will be due — the date the promise names. */
  dueAt: Date;
}

/** Is this instance offering the Upload a lead screen at all? */
export async function partnerIntakeEnabled(db: DbOrTx): Promise<boolean> {
  return Boolean((await getSettings(db)).partnerLeadForm) && intakeBlocker() === null;
}

/**
 * What stops a saved form key from showing partners the page, or null when
 * nothing does. The portal's gate and Settings → Options both ask this, so the
 * screen cannot tell an admin partners see a page the portal does not draw.
 *
 * - `forms_origin`: nowhere to frame the form from (see `formsOrigin`).
 * - `website_secret`: every upload arrives through /api/webhooks/website, the
 *   one route that reads the partner's token, and it answers 503 without
 *   WEBSITE_WEBHOOK_SECRET — so a partner would fill the form in and the lead
 *   would never land. The route's own predicate, so the two cannot disagree.
 */
export function intakeBlocker(): "forms_origin" | "website_secret" | null {
  if (!formsOrigin()) return "forms_origin";
  if (!features.websiteWebhook()) return "website_secret";
  return null;
}

/**
 * Where the hosted form lives: `PAMPAS_ORIGIN`, else the forms host under
 * `CODEFOX_APEX`. With neither, a configured form key still shows nobody the
 * page — which is how production ran from 17 to 22 September without a single
 * partner seeing Upload a lead. Settings → Options says so now.
 */
export function formsOrigin(): string | null {
  return originFor("pampas", process.env);
}

/**
 * Why a form key cannot be the partner referral form, or null. Pampas serves a
 * published form's definition to anyone at `/api/public/forms/<key>`, so it is
 * read before the key is saved: a form without the hidden `submission_token`
 * field takes every upload and credits no partner, and a key with no published
 * form shows partners a broken page. Pampas not reached, or a form behind a
 * password, is not read, and the key saves as before.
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
 * Null when the instance has not configured a form, has no forms origin to
 * reach, or has no website secret for the uploads to arrive with — each of
 * which means the screen does not exist here, rather than that something went
 * wrong.
 */
export async function partnerIntake(
  db: DbOrTx,
  session: { partnerId: string; partnerUserId: string },
  now = new Date(),
): Promise<PartnerIntake | null> {
  const { partnerLeadForm, firstResponseBusinessDays } = await getSettings(db);
  const origin = formsOrigin();
  if (!partnerLeadForm || !origin || intakeBlocker()) return null;

  // Minted here, server side, from the session — never from a query parameter
  // the partner could edit. See `intake-token.ts`: that distinction is the whole
  // of S-3, and it is the difference between attribution and a suggestion.
  const token = mintIntakeToken(session, now);
  return {
    src: `${origin}/f/${encodeURIComponent(partnerLeadForm)}?embed=1&submission_token=${encodeURIComponent(token)}`,
    // The team's reply window (PROC-03, PART-07): what the portal promises the partner.
    dueAt: firstResponseDueAt(now, undefined, firstResponseBusinessDays),
  };
}
