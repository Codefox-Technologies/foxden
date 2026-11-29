import { env } from "@/lib/config/env";
import type { OrgBranding } from "@/lib/branding";
import { BRAND } from "./brand";
import type { MailMessage } from "./transport";
import { composeEmail, type EmailBlock } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, productEmailBrand, resolveEmailBrand, type EmailFooterLine } from "@codefox/shared/email/shell.ts";
import { orgName } from "@/lib/config/org";

/**
 * The transactional email builders (spec §7 + the §9 ops alert). Pure
 * functions: each
 * returns a MailMessage ready to enqueue as an `email.send` job payload.
 * All I/O — sender-name lookups, recipient fan-out — belongs to callers.
 *
 * Each body is the suite's one mail (`composeEmail`, @codefox/shared/email):
 * the branded card and its text part come from the same paragraphs, so the
 * two cannot disagree, and every string a person typed is escaped there. The
 * only asset is the corsac mark PNG, self-hosted by the app and addressed
 * from env().BASE_URL, never a request host, never a third-party CDN.
 */

export interface DocEmailInfo {
  id: string;
  title: string;
  emailSubject?: string | null;
  emailMessage?: string | null;
}

export interface RecipientEmailInfo {
  id: string;
  name: string;
  email: string;
  signingToken: string | null;
  /** What is being asked of them; absent means signer (pre-dates approvers and viewers). */
  role?: string;
}

/**
 * What an invitation asks for, by role. The wording says the actual request:
 * a viewer is never told their signature is wanted.
 */
const ASK = {
  signer: {
    request: (who: string, title: string) => `${who} has requested your signature on "${title}".`,
    self: (title: string) => `Your signature is needed on "${title}", which you sent.`,
    subject: (title: string) => `Signature requested: ${title}`,
    selfSubject: (title: string) => `Your signature is needed: ${title}`,
    turnSubject: (title: string) => `Your turn to sign: ${title}`,
    turn: (title: string) => `The signers before you are done, so it is your turn to sign "${title}".`,
    reminder: (title: string) => `This is a reminder that "${title}" is still waiting for your signature.`,
    cta: "Review and sign",
  },
  approver: {
    request: (who: string, title: string) =>
      `${who} has asked for your approval of "${title}". Open it to approve or decline.`,
    self: (title: string) => `Your approval is needed on "${title}", which you sent.`,
    subject: (title: string) => `Approval requested: ${title}`,
    selfSubject: (title: string) => `Your approval is needed: ${title}`,
    turnSubject: (title: string) => `Your turn to approve: ${title}`,
    turn: (title: string) => `The people before you are done, so it is your turn to approve "${title}".`,
    reminder: (title: string) => `This is a reminder that "${title}" is still waiting for your approval.`,
    cta: "Review and approve",
  },
  viewer: {
    request: (who: string, title: string) =>
      `${who} has asked you to review "${title}". Open it and confirm that you have read it.`,
    self: (title: string) => `Your review is needed on "${title}", which you sent.`,
    subject: (title: string) => `Review requested: ${title}`,
    selfSubject: (title: string) => `Your review is needed: ${title}`,
    turnSubject: (title: string) => `Your turn to review: ${title}`,
    turn: (title: string) => `The people before you are done, so it is your turn to review "${title}".`,
    reminder: (title: string) => `This is a reminder that "${title}" is still waiting for you to review it.`,
    cta: "Open and review",
  },
};

function askFor(recipient: { role?: string }): (typeof ASK)["signer"] {
  return recipient.role === "approver" ? ASK.approver : recipient.role === "viewer" ? ASK.viewer : ASK.signer;
}

interface Link {
  url: string;
  label: string;
}

/**
 * `branding` (org name, logo, accent, support address, footer line) is
 * applied only by the signer-facing builders that are handed it: invite,
 * your-turn, reminder and completion. Null or absent renders the product's
 * own look. The accent arrives as a contrast-safe `accentFill`
 * (lib/branding/contrast.ts), so white button text on it clears 4.5:1
 * whatever the admin typed. The last footer line is the suite's byline,
 * "Sent with Corsac Sign, by Codefox".
 */
function build(
  heading: string,
  paras: EmailBlock[],
  link?: Link,
  branding?: OrgBranding | null,
): { html: string; text: string } {
  // House rule (PR #287): asset + link URLs derive from env().BASE_URL,
  // never a request host. The mark is the app's own rasterized copy of
  // public/brand/corsac.svg, Gmail strips SVG, so emails get the PNG.
  const markSrc = `${env().BASE_URL}/brand/corsac-mark-email.png`;
  // Corsac's own logo is app-relative; the company's, from Codefox Admin, is already a full address.
  const logoSrc = branding?.logoUrl ? (/^https?:\/\//.test(branding.logoUrl) ? branding.logoUrl : `${env().BASE_URL}${branding.logoUrl}`) : null;
  const own = Boolean(logoSrc || branding?.name);
  const base = {
    ...productEmailBrand("corsac", { name: BRAND.product.name }),
    // The mark's alt is empty: with images off, the name beside it already says it once.
    ...(own ? {} : { markUrl: markSrc }),
  };
  const footer: EmailFooterLine[] = [
    ...(branding?.footer ? [branding.footer] : []),
    ...(branding?.supportEmail ? [{ lead: "Questions?", label: branding.supportEmail, url: `mailto:${branding.supportEmail}` }] : []),
  ];
  return composeEmail({
    brand: resolveEmailBrand({ name: branding?.name, accent: branding?.accentFill, logoUrl: logoSrc }, base),
    title: heading,
    body: paras,
    action: link ? { url: link.url, label: link.label, fallbackLabel: LINK_FALLBACK } : undefined,
    footer,
    byline: BRAND.product.name,
  });
}

function signingMail(args: {
  doc: DocEmailInfo;
  recipient: RecipientEmailInfo;
  subject: string;
  emailType: "invite" | "your_turn" | "reminder";
  paras: string[];
  branding?: OrgBranding | null;
}): MailMessage {
  const link: Link = {
    url: `${env().BASE_URL}/sign/${args.recipient.signingToken}`,
    label: askFor(args.recipient).cta,
  };
  return {
    to: args.recipient.email,
    subject: args.subject,
    ...build(args.subject, args.paras, link, args.branding),
    emailType: args.emailType,
    documentId: args.doc.id,
    recipientId: args.recipient.id,
  };
}

/**
 * The code that proves an address before a signing session opens (a signer who
 * must verify, a direct link's visitor). One builder for both, so the two mails
 * cannot drift. The code is in the body and never in the subject.
 */
export function codeEmail(input: {
  to: string;
  code: string;
  minutes: number;
  documentId?: string;
  recipientId?: string;
}): MailMessage {
  const { to, code, minutes, documentId, recipientId } = input;
  return {
    to,
    subject: "Your Corsac Sign code",
    ...build("Your code", [
      "Enter this code to continue:",
      { code },
      `It expires in ${minutes} minutes. If you did not ask for it, you can ignore this email.`,
    ]),
    emailType: "otp_code",
    ...(documentId ? { documentId } : {}),
    ...(recipientId ? { recipientId } : {}),
  };
}

/**
 * `selfSigner`: this recipient IS the person who sent the document ("I sign
 * too" in the builder). They still get the mail — it is the only thing that
 * tells anyone their turn has started — but not addressed as though a
 * stranger were asking them for it. A sender-authored subject override still
 * wins: they wrote it knowing who is on the document.
 */
export function inviteEmail(input: {
  doc: DocEmailInfo;
  recipient: RecipientEmailInfo;
  senderName: string;
  selfSigner?: boolean;
  branding?: OrgBranding | null;
}): MailMessage {
  const { doc, recipient, senderName, selfSigner, branding } = input;
  const ask = askFor(recipient);
  const opening = selfSigner ? ask.self(doc.title) : ask.request(senderName, doc.title);
  return signingMail({
    doc,
    recipient,
    subject:
      doc.emailSubject ??
      (selfSigner ? ask.selfSubject(doc.title) : ask.subject(doc.title)),
    emailType: "invite",
    paras: [opening, ...(doc.emailMessage ? [doc.emailMessage] : [])],
    branding,
  });
}

export function yourTurnEmail(input: {
  doc: DocEmailInfo;
  recipient: RecipientEmailInfo;
  branding?: OrgBranding | null;
}): MailMessage {
  const { doc, recipient, branding } = input;
  return signingMail({
    doc,
    recipient,
    subject: askFor(recipient).turnSubject(doc.title),
    emailType: "your_turn",
    branding,
    paras: [
      askFor(recipient).turn(doc.title),
      ...(doc.emailMessage ? [doc.emailMessage] : []),
    ],
  });
}

/** §9 auto-reminder sweep (and shape parity with the manual nudge): an invited, unfinished signer past the cadence. */
export function reminderEmail(input: {
  doc: DocEmailInfo;
  recipient: RecipientEmailInfo;
  branding?: OrgBranding | null;
}): MailMessage {
  const { doc, recipient, branding } = input;
  return signingMail({
    doc,
    recipient,
    subject: `Reminder: ${doc.title}`,
    emailType: "reminder",
    branding,
    paras: [
      askFor(recipient).reminder(doc.title),
      ...(doc.emailMessage ? [doc.emailMessage] : []),
    ],
  });
}

/**
 * A signer passed their part to someone else (0028). To the new signer: who
 * asked, why, and the fresh link. Typed `invite` because that is what it is to
 * the recipient of it: the first mail they get about this document.
 */
export function delegatedInviteEmail(input: {
  doc: DocEmailInfo;
  recipient: RecipientEmailInfo;
  fromName: string;
  reason: string;
  /** The signer had an access code; it was cleared, so the sender must share a new one. */
  needsAccessCode?: boolean;
  branding?: OrgBranding | null;
}): MailMessage {
  const { doc, recipient, fromName, reason, needsAccessCode, branding } = input;
  return signingMail({
    doc,
    recipient,
    subject: `Signature requested: ${doc.title}`,
    emailType: "invite",
    paras: [
      `${fromName} has asked you to sign "${doc.title}" in their place.`,
      `Their reason: ${reason}`,
      ...(needsAccessCode
        ? ["You will be asked for an access code. The sender will share it with you directly."]
        : []),
      ...(doc.emailMessage ? [doc.emailMessage] : []),
    ],
    branding,
  });
}

/** To the sender: who handed their part to whom, and why. The audit chain holds the same facts. */
export function delegationNotice(input: {
  doc: DocEmailInfo;
  to: string;
  from: { name: string; email: string };
  delegate: { name: string; email: string };
  reason: string;
  headHash?: string;
  /** The delegator's access code was cleared: nobody can open the link until a new one is set. */
  accessCodeCleared?: boolean;
  branding?: OrgBranding | null;
}): MailMessage {
  const { doc, to, from, delegate, reason, headHash, accessCodeCleared, branding } = input;
  const subject = `${from.name} passed their signature to ${delegate.name}: ${doc.title}`;
  const paras = [
    `${from.name} <${from.email}> asked ${delegate.name} <${delegate.email}> to sign "${doc.title}" in their place.`,
    `Reason: ${reason}`,
    "The link sent to the first address no longer works.",
    ...(accessCodeCleared
      ? [
          `${delegate.name} cannot open the document until you set a new access code for them ` +
            "on the document page and share it with them yourself. " +
            "The old code was removed because the first signer knew it.",
        ]
      : []),
  ];
  if (headHash) paras.push(headHashLine(headHash));
  const link: Link = { url: `${env().BASE_URL}/documents/${doc.id}`, label: "View document" };
  return {
    to,
    subject,
    ...build(subject, paras, link, branding),
    emailType: "delegation_notice",
    documentId: doc.id,
  };
}

export function ownerSignedNotice(input: {
  doc: DocEmailInfo;
  owner: { email: string };
  recipient: { id: string; name: string; role?: string };
}): MailMessage {
  const { doc, owner, recipient } = input;
  const verb =
    recipient.role === "approver" ? "approved" : recipient.role === "viewer" ? "reviewed" : "signed";
  const subject = `${recipient.name} ${verb}: ${doc.title}`;
  const paras = [`${recipient.name} has completed their part of "${doc.title}".`];
  const link: Link = { url: `${env().BASE_URL}/documents/${doc.id}`, label: "View document" };
  return {
    to: owner.email,
    subject,
    ...build(subject, paras, link),
    emailType: "owner_signed",
    documentId: doc.id,
    recipientId: recipient.id,
  };
}

/**
 * A feed event someone chose to get by email too (the bell's notification
 * settings, lib/notifications/topics.ts): what happened, on which document,
 * and the way back to it. Sent only to people the document's own mail does not
 * already reach (lib/notifications/service.ts).
 */
export function documentEventNotice(input: {
  doc: { id: string; title: string };
  to: string;
  event: "recipient.signed" | "recipient.declined" | "document.completed" | "document.expired";
  actorName?: string | null;
}): MailMessage {
  const { doc, to, event } = input;
  const who = input.actorName ?? "Someone";
  const { subject, line } =
    event === "recipient.signed"
      ? { subject: `${who} signed: ${doc.title}`, line: `${who} signed "${doc.title}".` }
      : event === "recipient.declined"
        ? { subject: `${who} declined: ${doc.title}`, line: `${who} declined to sign "${doc.title}".` }
        : event === "document.expired"
          ? { subject: `Expired: ${doc.title}`, line: `"${doc.title}" passed its deadline before everyone signed.` }
          : { subject: `Completed: ${doc.title}`, line: `"${doc.title}" is complete. Everyone has signed.` };
  const paras = [line, "You chose to get this by email. Change that from the bell in the sidebar, under Notification settings."];
  const link: Link = { url: `${env().BASE_URL}/documents/${doc.id}`, label: "View document" };
  return {
    to,
    subject,
    ...build(subject, paras, link),
    emailType: "event_notice",
    documentId: doc.id,
  };
}

/** §8 direct links: the owner hears the moment a verified visitor opens one. */
export function directLinkOpenedNotice(input: {
  doc: DocEmailInfo;
  to: string;
  signerName: string;
}): MailMessage {
  const { doc, to, signerName } = input;
  const subject = `${signerName} opened your direct link: ${doc.title}`;
  const paras = [
    `${signerName} confirmed their email address and opened your direct link for "${doc.title}". ` +
      `They have started signing.`,
  ];
  const link: Link = { url: `${env().BASE_URL}/documents/${doc.id}`, label: "View document" };
  return {
    to,
    subject,
    ...build(subject, paras, link),
    emailType: "direct_link_opened",
    documentId: doc.id,
  };
}

/**
 * Completion notice (spec §7): every party gets the final artifact and the
 * certificate of completion attached (as jsonb-safe attachmentKeys the
 * `email.send` handler resolves), plus the public verify link and — §6's
 * second publication surface — the seal certificate fingerprint.
 * `linkOnly` is the oversize fallback: nothing attached, the verify link
 * carries the document instead.
 */
export function completionNotice(input: {
  doc: DocEmailInfo;
  to: string;
  audience: "owner" | "recipient";
  recipientId?: string;
  verifyUrl: string;
  sealFingerprint: string;
  attachmentKeys?: { filename: string; fileKey: string }[];
  linkOnly?: boolean;
  branding?: OrgBranding | null;
}): MailMessage {
  const { doc, to, audience, recipientId, verifyUrl, sealFingerprint, attachmentKeys, linkOnly, branding } =
    input;
  const subject = `Completed: ${doc.title}`;
  const paras = [
    `"${doc.title}" is complete. Everyone has signed.`,
    linkOnly
      ? `The signed document is too large to attach. Download it at any time from the link below, ` +
        `which does not expire.`
      : `The signed document and its certificate of completion are attached.`,
    `Check this document at any time: ${verifyUrl}`,
    `Fingerprint of the certificate that sealed it (SHA-256), for your records: ${sealFingerprint}`,
  ];
  const link: Link | undefined =
    audience === "owner"
      ? { url: `${env().BASE_URL}/documents/${doc.id}`, label: "View document" }
      : undefined;
  return {
    to,
    subject,
    ...build(subject, paras, link, branding),
    emailType: "completion",
    documentId: doc.id,
    recipientId,
    attachmentKeys,
  };
}

/** §6: terminal notices hand every party the audit-chain head for later independent verification. */
function headHashLine(headHash: string): string {
  return (
    `Audit trail reference: ${headHash}. Keep it: it lets you check later ` +
    `that the record of this document has not been changed.`
  );
}

export function declineNotice(input: {
  doc: DocEmailInfo;
  to: string;
  recipientName: string;
  reason: string;
  headHash?: string;
}): MailMessage {
  const { doc, to, recipientName, reason, headHash } = input;
  const subject = `${recipientName} declined: ${doc.title}`;
  const paras = [`${recipientName} declined to sign "${doc.title}".`, `Reason: ${reason}`];
  if (headHash) paras.push(headHashLine(headHash));
  return {
    to,
    subject,
    ...build(subject, paras),
    emailType: "decline_notice",
    documentId: doc.id,
  };
}

export function voidNotice(input: {
  doc: DocEmailInfo;
  to: string;
  recipientId?: string;
  headHash?: string;
}): MailMessage {
  const { doc, to, recipientId, headHash } = input;
  const subject = `Voided: ${doc.title}`;
  const paras = [
    `"${doc.title}" has been voided by the sender. No action is needed, and its signing links no longer work.`,
  ];
  if (headHash) paras.push(headHashLine(headHash));
  return {
    to,
    subject,
    ...build(subject, paras),
    emailType: "void_notice",
    documentId: doc.id,
    recipientId,
  };
}

/** §9 expiry sweep: the owner and every invited, unfinished signer hear the window closed. */
export function expiryNotice(input: {
  doc: DocEmailInfo;
  to: string;
  recipientId?: string;
}): MailMessage {
  const { doc, to, recipientId } = input;
  const subject = `Expired: ${doc.title}`;
  const paras = [
    `"${doc.title}" has expired: its deadline passed before everyone signed. ` +
      `Its signing links no longer work.`,
  ];
  return {
    to,
    subject,
    ...build(subject, paras),
    emailType: "expiry_notice",
    documentId: doc.id,
    recipientId,
  };
}

/**
 * §9 catalog's "user invite": an admin invited someone to this instance.
 * Instance-level mail — it belongs to no document, so it carries neither a
 * documentId nor a recipientId and appends no audit event. The URL holds
 * the raw single-use token; the builder never logs or stores it.
 */
export function userInviteEmail(input: {
  to: string;
  url: string;
  invitedByName: string;
}): MailMessage {
  const { to, url, invitedByName } = input;
  const org = orgName();
  const subject = `${invitedByName} invited you to ${org} on Corsac Sign`;
  const paras = [
    `${invitedByName} invited you to join ${org} on Corsac Sign, where the team sends and signs documents.`,
    `Choose a name and a password to start. The link works once. If it has already ` +
      `been used or has expired, ask ${invitedByName} to send a new invitation.`,
  ];
  const link: Link = { url, label: "Accept invitation" };
  return {
    to,
    subject,
    ...build(subject, paras, link),
    emailType: "user_invite",
  };
}

/**
 * Operational alert with NO document: the worker is down, a job died with
 * nobody told, a backup stopped running. `opsAlert` cannot express these — it
 * hard-requires a `doc`, derives `documentId` from it, and addresses the
 * document's OWNER, whereas "the worker is dead" has no document and no owner
 * to address. Same `emailType`, so both land in the same operational stream;
 * instance-level like `userInviteEmail`, so it appends no audit event.
 */
export function instanceAlert(input: {
  to: string;
  subject: string;
  body: string;
}): MailMessage {
  const { to, subject, body } = input;
  return {
    to,
    subject,
    ...build(subject, [body]),
    emailType: "ops_alert",
  };
}

/**
 * Password reset: the account holder asked for a new password. Instance-level
 * mail like `userInviteEmail` — no documentId, no recipientId, no audit
 * event. The URL holds the raw single-use token; the builder never logs or
 * stores it. The copy names no account detail beyond the address it is sent
 * to, because the request that triggers it is unauthenticated.
 */
export function passwordResetEmail(input: { to: string; url: string }): MailMessage {
  const { to, url } = input;
  const org = orgName();
  const subject = `Reset your ${org} password on Corsac Sign`;
  const paras = [
    `Someone asked to reset the password for ${to} on Corsac Sign.`,
    `Choose a new password using the link below. It works once and expires in an hour. ` +
      `If you did not ask for this, ignore this message. Your password has not changed.`,
  ];
  const link: Link = { url, label: "Choose a new password" };
  return {
    to,
    subject,
    ...build(subject, paras, link),
    emailType: "password_reset",
  };
}

/** Operational alert to the document owner (§9): TSA failures, clock drift. */
export function opsAlert(input: {
  doc: DocEmailInfo;
  to: string;
  subject: string;
  body: string;
}): MailMessage {
  const { doc, to, subject, body } = input;
  return {
    to,
    subject,
    ...build(subject, [body]),
    emailType: "ops_alert",
    documentId: doc.id,
  };
}
