import { env } from "@/lib/config/env";
import type { OrgBranding } from "@/lib/branding";
import { BRAND } from "./brand";
import type { MailMessage } from "./transport";
import { composeEmail, type EmailBlock } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, productEmailBrand, resolveEmailBrand, type EmailFooterLine } from "@codefox/shared/email/shell.ts";
import { orgName } from "@/lib/config/org";

/**
 * Pure: all I/O belongs to callers. `composeEmail` makes the card and the text part from the same paragraphs
 * and escapes what a person typed. The mark is addressed from BASE_URL, never a request host or a third-party
 * CDN.
 */

interface DocEmailInfo {
  id: string;
  title: string;
  emailSubject?: string | null;
  emailMessage?: string | null;
}

interface RecipientEmailInfo {
  id: string;
  name: string;
  email: string;
  signingToken: string | null;
  /** Absent means signer. */
  role?: string;
}

/** A viewer is never told their signature is wanted. */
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
 * `branding` is applied only by the signer-facing builders: invite, your-turn, reminder and completion. Null
 * renders the product's own look. `accentFill` arrives contrast-safe (lib/branding/contrast.ts).
 */
function build(
  heading: string,
  paras: EmailBlock[],
  link?: Link,
  branding?: OrgBranding | null,
): { html: string; text: string } {
  // URLs derive from BASE_URL, never a request host. Gmail strips SVG, so emails get the PNG.
  const markSrc = `${env().BASE_URL}/brand/corsac-mark-email.png`;
  // Corsac's own logo is app-relative; the company's from Admin is already a full address.
  const logoSrc = branding?.logoUrl ? (/^https?:\/\//.test(branding.logoUrl) ? branding.logoUrl : `${env().BASE_URL}${branding.logoUrl}`) : null;
  const own = Boolean(logoSrc || branding?.name);
  const base = {
    ...productEmailBrand("corsac", { name: BRAND.product.name }),
    // Empty alt: with images off, the name beside it already says it.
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

/** One builder for both, so the two mails cannot drift. The code is in the body, never in the subject. */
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
 * `selfSigner`: this recipient sent the document. They still get the mail, which is the only thing that says
 * their turn has started, in their own words. A subject the sender wrote still wins.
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

/** Typed `invite`: it is the first mail the new signer gets about this document. */
export function delegatedInviteEmail(input: {
  doc: DocEmailInfo;
  recipient: RecipientEmailInfo;
  fromName: string;
  reason: string;
  /** The old access code was cleared, so the sender must share a new one. */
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

/** The audit chain holds the same facts. */
export function delegationNotice(input: {
  doc: DocEmailInfo;
  to: string;
  from: { name: string; email: string };
  delegate: { name: string; email: string };
  reason: string;
  headHash?: string;
  /** Nobody can open the link until a new code is set. */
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

/** Sent only to people the document's own mail does not already reach (lib/notifications/service.ts). */
export function inboxNotice(input: {
  to: string;
  notice: { title: string; body: string | null; href: string | null };
}): MailMessage {
  const { to, notice } = input;
  const paras = [
    ...(notice.body ? [notice.body] : []),
    "You chose to get this by email. Change that from the bell in the sidebar, under Notification settings.",
  ];
  const link: Link | undefined = notice.href ? { url: `${env().BASE_URL}${notice.href}`, label: "Open" } : undefined;
  return { to, subject: notice.title, ...build(notice.title, paras, link), emailType: "event_notice" };
}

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
 * The attachments are jsonb-safe attachmentKeys that the `email.send` handler resolves. `linkOnly` is the
 * oversize fallback: nothing attached, the verify link carries the document.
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

/** The audit-chain head, so every party can verify independently later. */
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

/** To the owner and every invited, unfinished signer. */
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
 * Belongs to no document, so it appends no audit event. The URL holds the raw single-use token: never log or
 * store it.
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
 * For alerts with no document, which `opsAlert` cannot carry: it addresses the document's owner. Appends no
 * audit event.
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
 * No audit event. The URL holds the raw single-use token: never log or store it. The copy names no account
 * detail beyond the address, because the request is unauthenticated.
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

/** To the document owner: timestamp failures, clock drift. */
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
