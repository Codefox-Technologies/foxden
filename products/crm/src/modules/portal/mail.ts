import { eq } from "drizzle-orm";
import { businessTimeZone, env, features } from "@/config/env";
import { sendMail } from "@/modules/messaging/transport";
import type { DbOrTx } from "@/db/client";
import { partners, partnerUsers } from "@/db/schema";
import { brandSender, getSendingBrand } from "@/modules/brands/service";
import { catalogue } from "@/common/catalogue";
import type { RecordNouns } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { dateLocale } from "@/common/date-format";
import { clientLinkLine, clientMail } from "@/modules/messaging/layout";

/**
 * These two emails carry a credential, so they must not go through `queueTemplateEmail`: a partner who
 * unsubscribed from a newsletter must still get the link into their account. Sent inline, not through the
 * job outbox, so the admin sees a failure and the raw token never sits in `job_outbox`. Every caller also
 * gets the link back, to pass on another way.
 */

type PortalMailKind = "invite" | "reset";

interface PortalMailInput {
  brandId: string;
  to: string;
  name: string;
  partnerName: string;
  kind: PortalMailKind;
  /** Absolute, single-use, already carrying the token. */
  link: string;
  expiresAt: Date;
}

export function portalSetPasswordLink(token: string): string {
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  return `${origin}/portal/set-password?token=${encodeURIComponent(token)}`;
}

/**
 * `company` is the client's `brand.name`, never ours and never `brand.fromName`, which is an envelope
 * label such as "Acme Sales". The sign-in address is spelled out because nothing else gives it to a
 * partner, and a used link looks like a loop.
 */
export function body(
  input: PortalMailInput,
  company: string,
  nouns: RecordNouns,
): { subject: string; text: string; html: string } {
  const signIn = `${env().APP_ORIGIN.replace(/\/+$/, "")}/portal/login`;
  // The exact minute on the business clock, with its zone: the link dies at that instant, and the partner
  // may be in another zone.
  const expires = input.expiresAt.toLocaleString(dateLocale(), {
    timeZone: businessTimeZone(),
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  });
  const first = input.name.trim().split(" ")[0] || input.name.trim();
  const t = catalogue("portalMail", nouns);
  const subject = t(input.kind === "invite" ? "inviteSubject" : "resetSubject", { company });
  const opening = t(input.kind === "invite" ? "inviteOpening" : "resetOpening", { company, firm: input.partnerName });
  const closing = t("closing", { company });
  const heading = t(input.kind === "invite" ? "inviteHeading" : "resetHeading");
  const mail = clientMail(company, {
    title: heading,
    body: [
      t("hello", { name: first }),
      opening,
      { note: t("expires", { expires }) },
      clientLinkLine(company, t("signInAfterLead"), signIn, t("signInAfterTail"), t("signInAfter", { url: signIn })),
    ],
    action: { url: input.link, label: t("button"), fallbackLabel: t("copyLink") },
    footer: [closing],
  });
  return { subject, ...mail };
}

/**
 * `false` when email is not configured or the provider refused, so the admin is told to pass the link on
 * by hand.
 */
export async function sendPortalMail(db: DbOrTx, input: PortalMailInput): Promise<boolean> {
  if (!features.email()) return false;
  const brand = await getSendingBrand(db, input.brandId);
  if (!brand) return false;
  const { subject, text, html } = body(input, brand.name, await getSettings(db));
  try {
    await sendMail({
      from: brandSender(brand),
      to: input.to,
      subject,
      text,
      html,
      // No List-Unsubscribe: this is a credential, not a broadcast.
    });
    return true;
  } catch {
    // A provider outage must not take the invite with it: the token is minted and the admin holds the link.
    return false;
  }
}

/**
 * An alert to our own side. Must not be suppressible by an unsubscribe. Returns whether it went out and
 * never throws: by the time this runs the lead already exists.
 */
export async function sendAlertMail(
  db: DbOrTx,
  input: { brandId: string; to: string | string[]; subject: string; text: string; html: string; headers?: Record<string, string> },
): Promise<boolean> {
  if (!features.email()) return false;
  const brand = await getSendingBrand(db, input.brandId);
  if (!brand) return false;
  try {
    await sendMail({
      from: brandSender(brand),
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      // No List-Unsubscribe of its own: an operational alert. A notice a person chose to be mailed brings its
      // own pair (notifications/email.ts).
      ...(input.headers ? { headers: input.headers } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolved from the account, because the reset flow is reached from an email address and knows only a
 * `partner_users` row.
 */
export async function portalMailContext(
  db: DbOrTx,
  partnerUserId: string,
): Promise<{ brandId: string; partnerName: string } | null> {
  const row = (
    await db
      .select({ brandId: partners.brandId, partnerName: partners.name })
      .from(partnerUsers)
      .innerJoin(partners, eq(partners.id, partnerUsers.partnerId))
      .where(eq(partnerUsers.id, partnerUserId))
      .limit(1)
  )[0];
  return row ?? null;
}
