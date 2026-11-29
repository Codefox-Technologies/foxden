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
 * The two emails the portal sends (PRD P-6).
 *
 * Both carry a credential — a single-use link that sets a password — and
 * neither is marketing. They therefore do NOT go through `queueTemplateEmail`
 * and the `email_messages` outbox, which exist for sequences and campaigns and
 * attach a `List-Unsubscribe` pair to everything they send. A partner who
 * unsubscribed from a newsletter must still receive the link that gets them
 * into their own account, and an invite that quietly landed in an
 * unsubscribe-suppressed state would be invisible to us and to them.
 *
 * Sent inline rather than through the job outbox on purpose. The outbox is the
 * right tool when nobody is watching; here an admin has just pressed a button
 * and is standing in front of the result, so a failure they can see and retry
 * beats a retry they cannot. It also keeps the raw token out of `job_outbox`,
 * where it would sit at rest in the same database that deliberately stores only
 * its hash.
 *
 * Every caller also gets the link back, so an admin can pass it on another way
 * when email is not configured — which is the normal state in local development.
 */

type PortalMailKind = "invite" | "reset";

interface PortalMailInput {
  brandId: string;
  to: string;
  /** The partner's own name, for the greeting. */
  name: string;
  /** The partner firm, so the mail says which relationship it is about. */
  partnerName: string;
  kind: PortalMailKind;
  /** Absolute, single-use, already carrying the token. */
  link: string;
  expiresAt: Date;
}

/** The link a partner follows to set their password. */
export function portalSetPasswordLink(token: string): string {
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  return `${origin}/portal/set-password?token=${encodeURIComponent(token)}`;
}

/**
 * `company` is the name of the client running this instance, never ours. These
 * two emails are the only part of the portal that arrives out of context — in
 * an inbox, beside everything else a partner was sent that day — so they are
 * also the only part that has to say outright whose portal it is. It is
 * `brand.name` rather than `brand.fromName`: the sender label is what goes on
 * the envelope (the settings placeholder is "Acme Sales"), while prose about a
 * partnership wants the company (placeholder "Acme LLC"), and a client who set
 * a sales alias would otherwise be introducing themselves by it.
 *
 * The sign-in address is spelled out because nothing else ever gives it to a
 * partner. The link works once, but it is the only address they hold, so they
 * come back through it — and a used link still opens "Set your password" and
 * refuses only after two passwords are typed, which reads as a loop.
 */
export function body(
  input: PortalMailInput,
  company: string,
  nouns: RecordNouns,
): { subject: string; text: string; html: string } {
  const signIn = `${env().APP_ORIGIN.replace(/\/+$/, "")}/portal/login`;
  // The link dies at an exact instant, a week to the minute after it was sent,
  // so the mail names that minute on the business clock and says which zone
  // that is: the partner may well be in another one. It used to print the UTC
  // date, which on a New York evening is already tomorrow, so a partner who
  // came back on the printed day found the link dead.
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
  // The words are the catalogue's (PART-19, the configuration plan's Day 6), in the instance's word for a partner.
  const t = catalogue("portalMail", nouns);
  const subject = t(input.kind === "invite" ? "inviteSubject" : "resetSubject", { company });
  const opening = t(input.kind === "invite" ? "inviteOpening" : "resetOpening", { company, firm: input.partnerName });
  const closing = t("closing", { company });
  const heading = t(input.kind === "invite" ? "inviteHeading" : "resetHeading");
  // The client's own look (`clientMail`): their name over a white card on the paper ground, the one action
  // as an ink button, the small print muted. Both parts come from the same blocks.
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
 * Send one of the two portal emails. Returns whether it actually went out —
 * `false` when email is not configured or the provider refused, so the caller
 * can tell the admin to pass the link on by hand rather than silently
 * pretending a partner has been invited.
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
    // A provider outage must not take the invite with it — the token is already
    // minted and the link is already in the admin's hands.
    return false;
  }
}

/**
 * An alert to our own side — the partner-referral alert (Phase 3, S-6), and a
 * signer opening a document Fennec drew (play 15) — through the same transport
 * as the two credential mails above and for the same reason: it must not be
 * suppressible by an unsubscribe. A referral that landed in a suppressed state
 * would be invisible to us and to the person who sent it.
 *
 * Returns whether it went out. Never throws — a provider outage must not take
 * the referral with it, and the lead is already created and already on the
 * partner's own list by the time this runs.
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
      // No List-Unsubscribe of its own: an operational alert, not a broadcast. A notice a person chose to be
      // mailed brings its one-click pair (notifications/email.ts).
      ...(input.headers ? { headers: input.headers } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The brand to send as, and the firm to name in the mail, for one account.
 *
 * The reset flow only knows a `partner_users` row — it is reached from an email
 * address, not from a partner page — so the sender has to be resolved from the
 * account rather than passed in.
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
