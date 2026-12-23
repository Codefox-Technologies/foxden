import { publicBase } from "@/lib/campaigns/tokens";
import { linkTokens } from "@/lib/links/secrets";

/**
 * Per-reader links, signed with `APP_SECRET` (or a previous one) under a namespace each. None expires and nothing is
 * stored. The ids are not secret; the signature is the credential.
 * A wire format: never change a namespace or the order of the parts once a link has gone out.
 */

const answers = linkTokens("growth-answer");
const testimonials = linkTokens("growth-testimonial");
const agreements = linkTokens("growth-testimonial-agree");
const withdrawals = linkTokens("growth-testimonial-withdraw");
const referrals = linkTokens("growth-referral");
const invites = linkTokens("growth-referral-invite");
const inviteStops = linkTokens("growth-referral-invite-stop");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

/** Never throws. */
function split(token: string, n: number): string[] | null {
  if (typeof token !== "string" || token.length > 300) return null;
  const parts = token.split(".");
  if (parts.length !== n + 1) return null;
  if (!parts.slice(0, n).every((p) => ID.test(p)) || !SIGNATURE.test(parts[n]!)) return null;
  return parts;
}

export interface AnswerParts {
  surveyId: string;
  campaignId: string;
  contactId: string;
}

export const answerToken = (p: AnswerParts): string => `${p.surveyId}.${p.campaignId}.${p.contactId}.${answers.mint([p.surveyId, p.campaignId, p.contactId])}`;

/** The survey, the round and the reader an answer token names, or null when this server did not sign it. */
export function readAnswerToken(token: string): AnswerParts | null {
  const parts = split(token, 3);
  if (!parts) return null;
  const [surveyId, campaignId, contactId, signature] = parts as [string, string, string, string];
  return answers.verify([surveyId, campaignId, contactId], signature) ? { surveyId, campaignId, contactId } : null;
}

export const answerUrl = (p: AnswerParts, score?: number, baseUrl?: string): string => `${publicBase(baseUrl)}/f/${answerToken(p)}${score === undefined ? "" : `?s=${score}`}`;

export interface TestimonialRequestParts {
  contactId: string;
  campaignId: string;
}

export const testimonialToken = (p: TestimonialRequestParts): string => `${p.contactId}.${p.campaignId}.${testimonials.mint([p.contactId, p.campaignId])}`;

export function readTestimonialToken(token: string): TestimonialRequestParts | null {
  const parts = split(token, 2);
  if (!parts) return null;
  const [contactId, campaignId, signature] = parts as [string, string, string];
  return testimonials.verify([contactId, campaignId], signature) ? { contactId, campaignId } : null;
}

export const agreementToken = (testimonialId: string): string => `${testimonialId}.${agreements.mint([testimonialId])}`;

/** A testimonial's agreement link (one added by hand, sent by a person): its id, or null. */
export function readAgreementToken(token: string): { testimonialId: string } | null {
  const parts = split(token, 1);
  if (!parts) return null;
  const [testimonialId, signature] = parts as [string, string];
  return agreements.verify([testimonialId], signature) ? { testimonialId } : null;
}

/**
 * A signed release is seen by others than the customer, so its link can never agree to anything: it only withdraws
 * words already agreed.
 */
export const withdrawToken = (testimonialId: string): string => `${testimonialId}.${withdrawals.mint([testimonialId])}`;

/** A withdraw-only link's testimonial, or null. */
export function readWithdrawToken(token: string): { testimonialId: string } | null {
  const parts = split(token, 1);
  if (!parts) return null;
  const [testimonialId, signature] = parts as [string, string];
  return withdrawals.verify([testimonialId], signature) ? { testimonialId } : null;
}

export const testimonialUrl = (p: TestimonialRequestParts, baseUrl?: string): string => `${publicBase(baseUrl)}/t/${testimonialToken(p)}`;
export const withdrawUrl = (testimonialId: string, baseUrl?: string): string => `${publicBase(baseUrl)}/t/${withdrawToken(testimonialId)}`;
export const agreementUrl = (testimonialId: string, baseUrl?: string): string => `${publicBase(baseUrl)}/t/${agreementToken(testimonialId)}`;

export interface ReferralParts {
  programId: string;
  contactId: string;
}

export const referralToken = (p: ReferralParts): string => `${p.programId}.${p.contactId}.${referrals.mint([p.programId, p.contactId])}`;

/** The programme and the referrer a referral token names, or null. */
export function readReferralToken(token: string): ReferralParts | null {
  const parts = split(token, 2);
  if (!parts) return null;
  const [programId, contactId, signature] = parts as [string, string, string];
  return referrals.verify([programId, contactId], signature) ? { programId, contactId } : null;
}

export const referralUrl = (p: ReferralParts, baseUrl?: string): string => `${publicBase(baseUrl)}/r/${referralToken(p)}`;

/** A namespace of its own, so the link a referrer shares (`/r/`) never opens it. */
export const referralInviteToken = (p: ReferralParts): string => `${p.programId}.${p.contactId}.${invites.mint([p.programId, p.contactId])}`;

/** The programme and the referrer an invite token names, or null. */
export function readReferralInviteToken(token: string): ReferralParts | null {
  const parts = split(token, 2);
  if (!parts) return null;
  const [programId, contactId, signature] = parts as [string, string, string];
  return invites.verify([programId, contactId], signature) ? { programId, contactId } : null;
}

export const referralInviteUrl = (p: ReferralParts, baseUrl?: string): string => `${publicBase(baseUrl)}/i/${referralInviteToken(p)}`;

/** The address a stop token names, or null. */
export function readInviteStopToken(token: string): string | null {
  if (typeof token !== "string" || token.length > 400) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "s" || !/^[A-Za-z0-9_-]{1,340}$/.test(parts[1]!) || !SIGNATURE.test(parts[2]!)) return null;
  if (!inviteStops.verify(["s", parts[1]!], parts[2]!)) return null;
  const email = Buffer.from(parts[1]!, "base64url").toString("utf8");
  return email.includes("@") ? email : null;
}
