import { HEAD } from "@/lib/brand/head";
import type { Band, SurveyKind } from "@/lib/db/schema";

/** Client-safe. */

export const SURVEY_LIMITS = { name: 120, question: 300, label: 60, followUp: 200, thanks: 300, comment: 2000, note: 500, quoteAgreement: 600, choice: 80, otherLabel: 40, choicesMin: 2, choicesMax: 8 } as const;

/** The whole of what a customer agrees to by ticking it, kept with the agreement exactly as shown. */
export const quoteAgreementDefault = (company: string): string =>
  `${company} may quote what I wrote above, with my name as I give it here, on its website and in its marketing. I can take this back at any time, from the link I am given after I press Send.`;

export const SCORE_KINDS = ["recommend", "rating"] as const;
export const isScoreKind = (kind: SurveyKind): kind is (typeof SCORE_KINDS)[number] => kind === "recommend" || kind === "rating";

export const EMAIL_KIND_REFUSAL = "A choice or open question is asked on your website or by the survey's link. In an email, ask a score, or invite people to a Pampas survey.";

export function surveyDefaults(kind: SurveyKind, company: string) {
  const name = company.trim() || "us";
  // The table's check: 0, 0 and no end words.
  const unscaled = { lowLabel: "", highLabel: "", scaleMax: 0, lowUpTo: 0, highFrom: 0, followUp: "", thanks: "Thank you. We read every answer." };
  if (kind === "choice") return { ...unscaled, question: "Which of these fits best?" };
  if (kind === "words") return { ...unscaled, question: `What could ${name} do better?` };
  if (kind === "pampas") return { ...unscaled, question: `A few questions from ${name}` };
  return kind === "recommend"
    ? {
        question: `How likely are you to recommend ${name} to a friend or colleague?`,
        lowLabel: "Not at all likely",
        highLabel: "Extremely likely",
        scaleMax: 10,
        lowUpTo: 6,
        highFrom: 9,
        followUp: "What is the main reason for your score?",
        thanks: "Thank you. We read every answer.",
      }
    : {
        question: `How happy are you with ${name}?`,
        lowLabel: "Very unhappy",
        highLabel: "Very happy",
        scaleMax: 5,
        lowUpTo: 2,
        highFrom: 4,
        followUp: "What could we do better?",
        thanks: "Thank you. We read every answer.",
      };
}

export function ratingBands(max: number): { lowUpTo: number; highFrom: number } {
  if (max === 3) return { lowUpTo: 1, highFrom: 3 };
  if (max === 4) return { lowUpTo: 1, highFrom: 4 };
  if (max === 5) return { lowUpTo: 2, highFrom: 4 };
  if (max === 7) return { lowUpTo: 3, highFrom: 6 };
  // Only a Pampas question may have these scales.
  if (max === 2) return { lowUpTo: 1, highFrom: 2 };
  if (max === 6) return { lowUpTo: 2, highFrom: 5 };
  if (max === 8 || max === 9) return { lowUpTo: 3, highFrom: 7 };
  return { lowUpTo: 4, highFrom: 8 };
}

export function bandWord(kind: SurveyKind, band: Band): string {
  if (kind === "recommend") return band === "high" ? "Promoter" : band === "middle" ? "Passive" : "Detractor";
  return band === "high" ? "Scored high" : band === "middle" ? "Scored in the middle" : "Scored low";
}

export const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `-${Math.abs(n)}` : "0");

export const SURVEY_REFUSE = {
  nameEmpty: "Give the survey a name: only your team sees it.",
  nameLong: `Keep the name under ${SURVEY_LIMITS.name} characters.`,
  notFound: "No survey has that id: list_surveys names them.",
} as const;

export const SITE_SURVEY_REFUSE = { notFound: "No survey on a site has that id: list_surveys names them." } as const;

export const LINK_PAGE_COPY = {
  thanksTitle: "Thank you",
  dead: "This question is not taking answers now, or the link was cut short when it was copied.",
  yourWords: "Your words",
  otherWords: (label: string) => `${label}: in your words`,
  again: "Nothing was kept: choose an answer, then press Send again.",
  tooMany: "Too many answers from here just now. Wait a minute, then send it again.",
  linkTitle: "Its own link",
  linkLine: "Anyone with the link can answer, on a page in your brand. Answers by its link carry no name.",
  print: "Print it at least 2 cm wide.",
  foot: (company: string) => `This page is ${company}'s, for a question they ask. It never asks for a password or a payment.`,
} as const;

export const ANSWER_COPY = {
  badLink: "It may have been cut short when it was copied. Open the link in the email again.",
  closedTitle: "This survey has closed",
  closed: (company: string) => `Thank you for opening it. ${company} is no longer taking answers to it.`,
  thanksTitle: "Thank you",
  change: "Change your answer",
  answeredBefore: (day: string) => `You answered on ${day}. You can answer again while this survey is open: your new answer takes the place of the last.`,
  quoteName: "Your name, as it should appear",
  previewIntro: "This is a preview of the page your customers see: nothing is saved here.",
  wordsAgreed: (company: string, day: string) => `You let ${company} quote your words on ${day}. You can take them back at any time:`,
  wordsWithdrawn: (day: string) => `You took your words back on ${day}.`,
  wordsLink: "Your words, and how to take them back",
  pressed: (n: number) => `You pressed ${n} in the email. Press Send to send ${n}, or choose another number first. Nothing is kept until you press Send.`,
  again: "Nothing was kept. Check your answer, then press Send again.",
  changed: "The words beside the box changed since you opened this page. Read them, then press Send again: nothing was kept.",
  missing: "Choose a number, then press Send. Nothing was kept.",
  long: (n: number) => `Your words are ${n.toLocaleString("en-GB")} characters long, and ${SURVEY_LIMITS.comment.toLocaleString("en-GB")} is the most this takes. Shorten them, then press Send again: nothing was kept.`,
} as const;

export const REVIEW_LIMITS = { name: 60, url: 2000, label: 60, prompt: 300, agreement: 600, sitesPerEmail: 3 } as const;

export const SITE_COPY = {
  google: { label: "Google", name: "Google", button: "Review us on Google", hint: "On your Business Profile, choose Ask for reviews and copy the link it gives (it starts https://g.page/ or https://search.google.com/local/writereview)." },
  trustpilot: { label: "Trustpilot", name: "Trustpilot", button: "Review us on Trustpilot", hint: "Your profile's review link: https://www.trustpilot.com/evaluate/ and your domain." },
  g2: { label: "G2", name: "G2", button: "Review us on G2", hint: "The link under Get reviews for your product on G2." },
  other: { label: "Another site", name: "", button: "Leave a review", hint: "Any review page of yours, over https." },
  own_page: { label: "Your own page", name: "Your own page", button: "Write a few words", hint: "A page here where a customer writes a few words and agrees, in your words, to their use." },
} as const;

export function ownPageDefaults(company: string) {
  const name = company.trim() || "us";
  return {
    prompt: `What would you tell someone thinking of buying from ${name}?`,
    agreement: `${name} may show what I wrote, with my name as I chose above, on its website and in its marketing. I can withdraw this at any time from this page.`,
  };
}

/** Always in sight at the top of the Reviews page. */
export const GATING_WORDS = {
  title: "Ask everyone the same way",
  why: "Google, Trustpilot and G2 forbid asking only the customers you expect to be happy, and consumer law in the UK, the EU and the US treats it as misleading.",
  refused: "A review request is never sent to a segment built from survey answers, nor to a tag or a topic given to such a segment's people in bulk; tagging or subscribing people by hand because of their answers, to get round this, is the same gating and breaks the review sites' terms.",
} as const;

export const GATING_MARK_REFUSAL = (what: string) =>
  `A request for reviews goes to customers chosen without regard to what they think of you. This audience uses ${what}, which was given to people picked by their survey answers: choosing people that way is what Google, Trustpilot and G2 forbid and consumer law in the UK, the EU and the US treats as misleading (review gating). Send it to an audience that does not use it.`;

export const GATING_CONDITION_REFUSAL = (condition: string) =>
  `This email asks for reviews and shows a block by survey answers (${condition}). Ask everyone the same way: take the condition off, or the request out.`;

export const GATING_REFUSAL = (segment: string) =>
  `A request for reviews goes to customers chosen without regard to what they think of you. ${segment} picks people by their survey answers, which Google, Trustpilot and G2 forbid and consumer law in the UK, the EU and the US treats as misleading (review gating). Send it to a segment that does not use survey answers, or to everyone on the topic.`;

export const REVIEW_REFUSE = {
  notFound: "No review site has that id: list_review_sites, or the Reviews page, names them.",
  kind: 'kind is "google", "trustpilot", "g2", "other" or "own_page".',
  nameEmpty: "Give the site a name: it is what your team sees.",
  nameLong: `Keep the name under ${REVIEW_LIMITS.name} characters.`,
  labelEmpty: "Write the words on its button.",
  labelLong: `Keep the button's words under ${REVIEW_LIMITS.label} characters.`,
  badLink: "Give the review page's full address, starting https://.",
  shortLink: "Use the full link Google gives: mail apps and the email's own checks distrust short links.",
  notGoogle: "That link is not Google's: a Google review link is on google.com or g.page.",
  notTrustpilot: "That link is not Trustpilot's: it is on trustpilot.com.",
  notG2: "That link is not G2's: it is on g2.com.",
  ownPageExists: "There is one own page already: change its words rather than add a second.",
  wordsEmpty: "Write the question on the page and the words a customer agrees to.",
  promptLong: `Keep the question under ${REVIEW_LIMITS.prompt} characters.`,
  agreementLong: `Keep the agreement words under ${REVIEW_LIMITS.agreement} characters.`,
  removed: "This review site was removed.",
  held: (campaign: string) => `"${campaign}" is going out with this site as it is. Change it after that email has gone, or send that email back to draft.`,
  inUse: (campaign: string) => `"${campaign}" asks for reviews here and is not done yet: remove the site once no email still carries it.`,
  journey: (journey: string) =>
    `The journey "${journey}" asks for reviews here, as the site is, in one of its emails. Change it after that journey is archived, or once a change that takes the site out is live and nobody is left on an earlier version that asks there.`,
  journeyInUse: (journey: string) =>
    `The journey "${journey}" asks for reviews here in one of its emails: remove the site once that journey is archived, or once a change that takes the site out is live and nobody is left on an earlier version that asks there.`,
  noSites: "Choose one to three review sites (list_review_sites names them).",
  tooMany: `A review request asks on at most ${REVIEW_LIMITS.sitesPerEmail} sites.`,
} as const;

export const REVIEW_COPY = {
  emptyTitle: "Say where you want reviews",
  emptyHint: "Your Google profile, Trustpilot, G2, or your own page here, where customers write a few words and agree to their use.",
  askedLine: `${HEAD.name} cannot see whether someone wrote a review on another site: those sites do not say.`,
  wentThroughLine:
    "Went through counts everyone who clicked a site's button, a click within a minute of the email going out included: that one is most likely a mail scanner checking the link, not a person.",
  thanksAsk: (site: string) => `Would you share your view on ${site} too?`,
} as const;

/** A testimonial holds a whole survey comment: the two limits are one. */
export const TESTIMONIAL_LIMITS = { text: SURVEY_LIMITS.comment, name: 120, detail: 120, note: 500, sixWords: 6 } as const;

export const NAME_AS_COPY = { full: "My full name", initial: "My first name and initial", none: "No name" } as const;

export const TESTIMONIAL_STATE_COPY = {
  waiting: { label: "Waiting for their agreement", tone: "warning" },
  agreed: { label: "Agreed", tone: "success" },
  withdrawn: { label: "Withdrawn", tone: "danger" },
} as const;

export const SOURCE_COPY_TESTIMONIAL = { review_page: "Your own page", survey: "A survey answer", added: "Added by hand", call: "A call", meeting: "A meeting" } as const;

export const TESTIMONIAL_REFUSE = {
  notFound: "No testimonial has that id: list_testimonials, or the Reviews page, names them.",
  releaseOut: "A release with this name and detail is out for signature in Corsac: change how they are named once it is signed, declined or cancelled.",
  noOwnPage: "Set up your own page on Reviews first: it holds the words a customer agrees to.",
  textEmpty: "Write the words: what the customer said, as they said it.",
  textLong: `Keep the words under ${TESTIMONIAL_LIMITS.text} characters.`,
  nameEmpty: "Give the customer's name as they would want it read.",
  nameLong: `Keep the name under ${TESTIMONIAL_LIMITS.name} characters.`,
  detailLong: `Keep the detail line under ${TESTIMONIAL_LIMITS.detail} characters.`,
  nameAs: 'name_as is "full", "initial" or "none".',
  contactGone: "No contact has that id: list_contacts names them.",
  featureNotAgreed: "Only a testimonial the customer agreed to can be featured.",
  wordsAgreed: "The customer agreed to these words as they are. To use other words, add a new testimonial and send them its agreement link.",
  noteNeeded: "Say why it is withdrawn, in a few words: for example, they asked by email on 3 December.",
  noteLong: `Keep the note under ${TESTIMONIAL_LIMITS.note} characters.`,
  withdrawn: "This testimonial was withdrawn.",
  tickPerson: "Only a person in your team ticks We may quote them: an agent or a tool cannot.",
  tickNeedsRelease: "This workspace quotes a customer only with their own agreement: their click on their link, or a release they sign (Settings, Writing, Customer quotes).",
  tickWithdrawn: "These words were withdrawn: only the customer can agree to them again, on their own page.",
  tickSigning: "A release for these words is out for signature in Corsac: they agree there, by signing it.",
} as const;

export const TESTIMONIAL_COPY = {
  emptyHint: "When a customer writes for you and agrees to it, their words appear here.",
  linkHint: "Send this link to them yourself. They can change the words before they agree.",
  tickWording: "We may quote them",
  tickTitle: "May you quote them?",
  tickHint: "Tick it when they have told you they are happy to be quoted. Your name and the time are kept with it, and they can still withdraw at any time.",
  tickButton: "Record it",
  withdrawnAlert: (day: string) => `Withdrawn on ${day}. Take it down wherever you used it.`,
  featuredHint: "Featured testimonials are the ones your team has chosen to use.",
  bell: (name: string) => `${name} withdrew their testimonial. Take it down wherever you used it.`,
  pageThanks: "Thank you. You can withdraw this at any time from this page.",
  pageAgreed: (company: string, day: string) => `You agreed on ${day} that ${company} may use your words. You can take them back at any time, here.`,
  pageWithdrawLine: (company: string) => `Withdrawing tells ${company} to stop using your words, wherever they used them.`,
  pageWithdrawn: (day: string, company: string) => `You withdrew this on ${day}. ${company} has been told to stop using it.`,
  pageClosed: "This page is no longer open",
  pageNotYetTitle: "Nothing to withdraw yet",
  pageNotYet: (company: string) => `These words are not agreed yet, so ${company} does not quote them. Once you sign the release, this page is where you can withdraw them at any time.`,
  pageSigningTitle: "Agree by signing the release",
  pageSigning: (company: string) => `${company} sent you a release to sign for these words. Agree there, by signing it, or decline it: nothing is agreed here meanwhile.`,
  agreeMissing: "Tick the box to agree, or close this page: nothing is kept until you do.",
  withdrawAsk: "Withdraw your words?",
  forCustomerTitle: "This page is for the customer",
  forCustomer: "You are signed in as one of the team, and only the customer can agree here, in their own browser. Send them this link; nothing was kept.",
  withdrawSure: "Yes, stop using my words",
  withdrawMissing: "Tick the box to withdraw them, or close this page: nothing changes until you do.",
  again: "Nothing was changed. Check the page, then press the button again.",
  quoteAgreementHint: "The whole sentence a customer agrees to by ticking the box: it is drawn beside the box and kept with their agreement exactly as they saw it.",
} as const;

export const WORDS_GATE = {
  notAgreed: (where: string, who: string) => `${where} quotes ${who}, who has not agreed to their words being used. Use agreed words, or wait for their agreement (Reviews, Testimonials).`,
  withdrawn: (where: string, who: string) => `${where} quotes ${who}, who withdrew their agreement. Take the quote out.`,
  gone: (where: string) => `${where} names a testimonial that is no longer here. Take the quote out, or choose it again.`,
  archived: (where: string, who: string) => `${where} quotes ${who}, whose contact is archived: an archived contact's words are not quoted. Take the quote out, or bring the contact back.`,
  changed: (where: string) => `${where} changes the words the customer agreed to. Quote them exactly, or ask them to agree to new words.`,
  attribution: (where: string, agreed: string) => (agreed ? `${where} names the customer differently from what they agreed to: "${agreed}", or no name.` : `${where} names a customer who chose to be quoted with no name. Leave the name off.`),
  loose: (who: string) => `This email holds the words of ${who}'s testimonial, which is not agreed (it waits for their agreement, or was withdrawn). Take those words out, or use them once they have agreed.`,
  loosePage: (who: string) => `This page holds the words of ${who}'s testimonial, which is not agreed (it waits for their agreement, or was withdrawn). Take those words out, or publish once they have agreed.`,
  loosePost: (who: string) => `This post holds the words of ${who}'s testimonial, which is not agreed (it waits for their agreement, or was withdrawn). Take those words out, or post once they have agreed.`,
  looseArchived: (what: "email" | "page" | "post", who: string) =>
    `This ${what} holds the words of ${who}'s testimonial, whose contact is archived: an archived contact's words are not quoted. Take those words out, or bring the contact back.`,
} as const;

export const REFERRAL_LIMITS = { name: 120, reward: 120, offer: 160, note: 300, label: 60, invitesAtOnce: 5, invitesPerDay: 10, invitesPerWorkspaceDay: 300 } as const;

export const REASON_COPY = {
  self: "Their own address",
  known: "Already a contact",
  cap: "The referrer had all the rewards the programme gives",
  closed: "The programme had closed",
  burst: "Many through one link in a day: waits for a look",
  judged: "A person decided it does not count",
} as const;

export const REFERRAL_COPY = {
  emptyTitle: "Reward customers who bring a friend",
  emptyHint: `Each contact gets their own link to a sign-up form. When a friend signs up and confirms their address, ${HEAD.name} records the reward you promised; you give it.`,
  countsLine: "A referral counts when the friend signs up through the link and confirms their address.",
  invited: "A friend invited you.",
  offerLine: (offer: string) => `Sign up and confirm your address, and you get ${offer.replace(/^./, (c) => c.toLowerCase()).replace(/\.$/, "")}.`,
  blockLabel: "Your link to share",
  sentence: "Know someone who would like our emails? Share your link below. If you share it in public, say you get a reward.",
  bell: (program: string) => `A referral in ${program} needs a look before it counts.`,
  previewIntro: "Each reader's own link opens your sign-up form, with a line saying a friend invited them. Nothing is saved here.",
  badLink: "It may have been cut short when it was copied. Ask the person who shared it for the whole link.",
  inviteLine: "Or invite friends by email",
  inviteTitle: "Invite friends by email",
  inviteIntro: (company: string, offer: string) => `Give up to ${REFERRAL_LIMITS.invitesAtOnce} addresses. ${company} sends each one email, once, naming you, with your link${offer ? ` and its offer: ${offer.replace(/\.$/, "")}` : ""}. Nobody is emailed twice, and nobody who asked ${company} not to email them.`,
  inviteAFriend: "A friend",
  inviteStopLink: (company: string) => `Do not want emails from ${company}? Stop them`,
  inviteStopTitle: (company: string) => `Stop emails from ${company}`,
  inviteStopIntro: (company: string) => `Press the button and ${company} will not email this address again, whoever gives it to them.`,
  inviteStopButton: "Stop emails to this address",
  inviteStopped: (company: string) => `Done. ${company} will not email this address again.`,
  inviteNamedAs: (name: string) => `Each email names you as ${name}.`,
  inviteAddresses: "Their email addresses",
  inviteAddressesHint: "One per line, or separated by commas.",
  inviteSend: "Send the invitations",
  inviteSent: "Thank you. Your invitations are on their way to the addresses that could take one.",
  inviteMissing: `Give at least one email address, at most ${REFERRAL_LIMITS.invitesAtOnce}.`,
  inviteLimit: `You have sent today's invitations (${REFERRAL_LIMITS.invitesPerDay} a day). Try again tomorrow, or share your link.`,
  inviteOffTitle: "Invitations by email are off",
  inviteOff: "Share your own link with friends instead.",
  inviteClosed: "This programme has closed",
  invitePreview: "Each referrer's own page lets them invite a few friends by email. Nothing is sent from here.",
  inviteSubject: (name: string, company: string) => `${name} thinks you would like ${company}`,
  inviteBody: (name: string, company: string, offer: string) => [
    `${name} asked ${company} to send you this. They thought you would like what ${company} sends by email.`,
    ...(offer ? [`Sign up through ${name}'s link and you get ${offer.replace(/^./, (c) => c.toLowerCase()).replace(/\.$/, "")}.`] : []),
    `This is the only email you get about it: ${company} will not write to you again unless you sign up. To ask them never to, reply to this email.`,
  ],
  standing: { unsubscribed: "Has unsubscribed since", do_not_mail: "On the do-not-mail list since", gone: "Erased since" } as const,
} as const;

export const FENNEC_COPY = {
  setAside: (survey: string) => `Fennec would not take an answer to ${survey}, so it was set aside and will not be sent again. The answers after it went on.`,
  onSite: "On the website",
  byLink: "By the survey's link",
} as const;
