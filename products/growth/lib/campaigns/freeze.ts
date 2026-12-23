import { unsubscribeHeaders } from "@codefox/shared/email/envelope.ts";
import type { RuleGroup } from "@/lib/audience/rules/tree";
import type { SubjectTest, Variant } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import { renderEmail, type MergeValues, type RenderContext } from "@/lib/design/render";
import { fromLine } from "@/lib/mail/senders";
import { growthTags } from "@/lib/mail/tags";
import type { GrowthMail } from "@/lib/email/transport";
import { trackingHook, type FrozenTracking } from "@/lib/tracking/links";
import { openUrl } from "@/lib/tracking/tokens";
import { emailBookUrl } from "@/lib/booking/links";
import { askUrls } from "@/lib/feedback/asks";
import type { FrozenAsks } from "@/lib/feedback/ask-shapes";
import type { SpamBand } from "@/lib/delivery/spam/rules";
import { unsubscribeUrl, webCopyUrl } from "./tokens";
import { versionOf, type FrozenVersion } from "./versions";
import { metFor } from "@/lib/design/conditions";
import { riding } from "./riding";

/**
 * What a campaign sends, frozen onto it the moment it starts. Nothing a person changes later reaches a send already
 * under way; the send reads only this.
 */
export interface Frozen {
  /** When it was frozen: a segment's relative dates ("added in the last 30 days") are read as of this moment. */
  at: string;
  subject: string;
  document: EmailDocument;
  sender: { id: string; name: string; email: string; replyTo: string | null; domainId: string; domain: string };
  topic: { id: string; name: string };
  audience: { kind: "topic"; rule: string } | { kind: "segment"; id: string; name: string; segmentKind: "dynamic" | "frozen"; rules: RuleGroup | null };
  company: { name: string; address: string | null; logoUrl: string | null; accent: string | null };
  /**
   * Absent when tracking was off (and on every campaign frozen before tracking existed): its copies carry the links as
   * written and no pixel.
   */
  tracking?: FrozenTracking | null;
  subjectTest?: SubjectTest | null;
  /** Every version of a test but A, whole. Absent on an older test, which tested B's subject. */
  versions?: FrozenVersion[] | null;
  /** As they were when it started: each reader's copy draws these, with that reader's own addresses. */
  asks?: FrozenAsks | null;
  /**
   * Absent on every campaign frozen before the check existed, and when the design could not be read. In a test, the
   * highest version's, with its version.
   */
  spam?: { score: number; band: SpamBand; version?: "a" | "b" | "c" } | null;
  /** "show" when it shows in its topic's public archive once it has gone; absent, it does not. */
  archive?: "show";
  /** Goes even to people at the frequency cap (a campaign's draft, or a journey's email step, said so). Absent: it does not. */
  pastCap?: true;
  /** Each at their own usual hour (or the audience's), inside this many hours of the release. Absent: all at once. */
  sendHours?: { windowHours: 6 | 12 | 24 };
  /**
   * Present while the company wrote in more than one language or changed its footer words. Absent: each reader gets the
   * email as it always did.
   */
  languages?: { default: string; on: string[] };
  translations?: Record<string, { subject: string; document: EmailDocument }>;
  footerWords?: Record<string, { why: string; unsubscribe: string }>;
}

export interface ContactValues {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  attributes: Record<string, string>;
  language?: string | null;
}

export function mergeValuesOf(c: ContactValues): MergeValues {
  return { first_name: c.firstName, last_name: c.lastName, company: c.company, email: c.email, attributes: c.attributes };
}

export const retryKey = (campaignId: string, contactId: string): string => `${campaignId}:${contactId}`;

/** Their web copy (`web` true) carries neither the open pixel nor the line to itself: opening a page is not an open. */
function readerEmail(campaignId: string, frozen: Frozen, contact: ContactValues, baseUrl: string, variant: Variant | null, conditionsMet: readonly string[], web: boolean) {
  // A reader whose language's translation rode gets it whole (its subject and email, from the version's sender): chosen
  // once from what was frozen, never translated in flight.
  const base = versionOf(frozen, variant);
  const lang = riding(frozen, contact);
  const version = lang ? { ...base, subject: frozen.translations![lang]!.subject, document: frozen.translations![lang]!.document } : base;
  const subject = version.subject;
  const footer = frozen.footerWords?.[lang ?? frozen.languages?.default ?? ""];
  const url = unsubscribeUrl({ contactId: contact.id, topicId: frozen.topic.id, campaignId }, baseUrl);
  const ctx: RenderContext = {
    ...(footer ? { footerWords: footer } : {}),
    companyAccent: frozen.company.accent,
    company: { name: frozen.company.name, address: frozen.company.address, logoUrl: frozen.company.logoUrl },
    baseUrl,
    unsubscribeUrl: url,
    values: mergeValuesOf(contact),
    subject,
    ...(frozen.tracking ? { link: trackingHook(frozen.tracking, contact.id, baseUrl), ...(web || frozen.tracking.opens === false ? {} : { pixel: openUrl({ campaignId, contactId: contact.id }, baseUrl) }) } : {}),
    ...(frozen.asks ? { asks: { ...frozen.asks, urls: askUrls(campaignId, contact.id, baseUrl) } } : {}),
    // This reader's own booking link: the booking Arctic reports back names the campaign and them.
    booking: { url: (memberId) => emailBookUrl({ campaignId, contactId: contact.id, memberId }, baseUrl) },
    // The conditions decided for this reader when the send started: never read again.
    show: { met: metFor(conditionsMet, variant ?? "a") },
    webCopy: !web && version.document.settings.webCopy?.show ? { url: webCopyUrl({ contactId: contact.id, campaignId }, baseUrl) } : "none",
  };
  return { version, subject, url, ...renderEmail(version.document, ctx, { lint: false }) };
}

/**
 * The one-click unsubscribe headers point at the same address as the footer's link. The renderer's lint is not run
 * again for each message: the design passed it when it started.
 */
export function messageFor(campaignId: string, frozen: Frozen, contact: ContactValues, baseUrl: string, variant: Variant | null = null, conditionsMet: readonly string[] = []): GrowthMail {
  const { version, subject, url, html, text } = readerEmail(campaignId, frozen, contact, baseUrl, variant, conditionsMet, false);
  return {
    to: contact.email,
    from: fromLine(version.sender),
    ...(version.sender.replyTo ? { replyTo: version.sender.replyTo } : {}),
    subject,
    html,
    text,
    emailType: "campaign",
    tags: growthTags("campaign", { campaign_id: campaignId, contact_id: contact.id }),
    idempotencyKey: retryKey(campaignId, contact.id),
    headers: unsubscribeHeaders(url, { oneClick: true }),
  };
}

export function webCopyHtmlFor(campaignId: string, frozen: Frozen, contact: ContactValues, baseUrl: string, variant: Variant | null, conditionsMet: readonly string[]): string {
  return readerEmail(campaignId, frozen, contact, baseUrl, variant, conditionsMet, true).html;
}
