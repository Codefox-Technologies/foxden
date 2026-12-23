import { REASON_COPY } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import type { ReleaseState, SuppressionReason } from "@/lib/db/schema";

export const RELEASE_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} chooses the release template.`,
  person: "A person sends a release from the testimonial's page: it emails the customer, so no tool sends one.",
  notConnected: `Corsac is not connected to ${HEAD.name}, so a release cannot be signed there.`,
  notChosen: "Choose the release template, the signer's role and the boxes for their words, their name and the withdraw link, on Settings, Writing.",
  sameBox: "Choose a different box for each: their words, their name and the withdraw link.",
  testMode: "That template is a practice one in Corsac (test mode), which a customer never receives: choose one that is not.",
  oneRole: "A release is signed by the customer alone: choose a template with one role, the one that signs.",
  noTemplate: "Corsac has no such template that it lets the studio use: share the template with members in Corsac.",
  corsacDown: "Corsac did not answer just now. Try again in a minute.",
  noRole: (role: string) => `The template has no role called ${role}.`,
  roleSigns: (role: string) => `The role ${role} does not sign on the template: choose the role that signs.`,
  noBox: (what: string, role: string) => `The box for the ${what} is not one of ${role}'s boxes on the template.`,
  notText: (what: string) => `The box for the ${what} is not a text box: choose a text box.`,
  noSignature: (role: string) => `${role} has nowhere to sign on the template: add a signature box for that role in Corsac.`,
  gone: "No testimonial has that id.",
  agreed: "These words are agreed already: nothing to sign.",
  withdrawn: "The customer withdrew these words: they cannot be asked for again. New words are a new testimonial.",
  name: "Give the name of the person who signs.",
  email: "Give the email address the release goes to.",
  /** A release is mail from the company, not a transactional message: the do-not-mail list and an archive hold it too. */
  doNotMail: (email: string, reason: SuppressionReason) =>
    `${email} is on the do-not-mail list (${REASON_COPY[reason].toLowerCase()}), so no release is sent to it: Corsac would email someone who asked for none. Ask for their agreement on the testimonial's own page instead.`,
  archived: (email: string) => `${email} belongs to an archived contact, so no release is sent to it. Bring the contact back first if they should hear from you.`,
  open: "A release for these words is out for signature already: check it, or wait for it.",
  changed: "The words or the name changed while the release was being made. Nothing was sent: send it again.",
  unsure: "Corsac did not say whether it sent the release. The studio asks Corsac again within a few minutes and shows here what it finds.",
  boxesUnread: "the boxes it locked could not be read back",
  notMade: (why: string) => `Corsac could not make the release (${why}). Nothing was sent.`,
  notSent: (why: string) => `Corsac could not send the release (${why}). Nothing was sent; try again.`,
  none: "No release was sent for this testimonial.",
} as const;

const CLOSED_WORDS: Partial<Record<ReleaseState, string>> = {
  declined: "declined the release",
  voided: "had their release cancelled in Corsac",
  expired: "did not sign before the release ran out",
  practice: "signed a practice release, which does not count",
};

export const RELEASE_COPY = {
  notSentTitle: (who: string) => `The release for ${who} was not sent`,
  draftMayRemain: "Corsac did not answer for a day, so a draft of it may still be there, never sent: delete it in Corsac.",
  title: (company: string) => `Permission to quote you: ${company}`,
  voidReason: "The words or the name this release was for changed, or were withdrawn.",
  notNamed: "Quoted without a name",
  withdrawLine: (link: string) => `To stop being quoted at any time after you sign, open ${link}`,
  signedTitle: (who: string) => `${who} signed the release`,
  signedBody: "Their words are agreed and may be quoted.",
  closedTitle: (who: string, state: ReleaseState) => `${who} ${CLOSED_WORDS[state] ?? "closed the release"}`,
  closedBody: (state: ReleaseState) =>
    state === "declined" ? "Their words are not agreed: they cannot be quoted." : state === "practice" ? "A practice template's release agrees to nothing: send one made from a real template." : "Their words are still waiting: send the release again, or the agreement link.",
  card: "A signed release",
  cardHint: "They get an email with a release to sign, made from your template with their exact words, the name they are quoted by and how to withdraw locked in it. Once they sign, their words are agreed as they signed them.",
  knownEmail: "It goes to the address you hold for them.",
  send: "Send for signature",
  check: "Check now",
  state: {
    sending: "Being sent",
    sent: "Out for signature",
    signed: "Signed",
    declined: "Declined",
    voided: "Cancelled in Corsac",
    expired: "Ran out",
    stale: "Cancelled: the words changed",
    withdrawn: "Cancelled: the words were withdrawn",
    failed: "Not sent",
    practice: "Not counted: a practice template",
  } satisfies Record<ReleaseState, string>,
  chip: (stateWords: string) => `Release: ${stateWords}`,
  tone: {
    sending: "warning",
    sent: "warning",
    signed: "success",
    declined: "danger",
    voided: "neutral",
    expired: "neutral",
    stale: "neutral",
    withdrawn: "neutral",
    failed: "danger",
    practice: "neutral",
  } satisfies Record<ReleaseState, "warning" | "success" | "danger" | "neutral">,
  settings: "Signed releases",
  settingsHint: "A customer can agree to be quoted by signing a release in Corsac, made from your own template. Share the template with members in Corsac, give it one signing role, a signature box and three text boxes: their words, their name and the withdraw link.",
} as const;
