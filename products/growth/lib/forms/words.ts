import { HEAD } from "@/lib/brand/head";
import type { SignupBlock, SignupState } from "@/lib/db/schema";

type Tone = "neutral" | "quiet" | "accent" | "info" | "success" | "warning" | "danger";

export const FORM_LIMITS = {
  name: 120,
  title: 120,
  intro: 600,
  button: 40,
  wording: 1000,
  message: 600,
  fields: 8,
  attributes: 3,
  label: 80,
  topics: 10,
  tags: 10,
  tag: 50,
  origins: 10,
  answer: 200,
  /** Confirmation emails one sign-up may be sent in all, and the least time between two. */
  mails: 3,
  resendMinutes: 5,
  /**
   * Days a confirmation link works, and a pending sign-up waits before it expires; on a single opt-in form, the days
   * what waits for proof is kept.
   */
  confirmDays: 7,
} as const;

export const FORM_REFUSE = {
  notFound: "No form has that id: list_forms, or the Forms page, names them.",
  confirmOff: `This workspace confirms every new form's addresses by email (Settings, Sending): only a person who can manage ${HEAD.name} turns it off for a form.`,
  defaultManage: `Only a person who can manage ${HEAD.name} can change whether new forms confirm by email.`,
  archive: `Only a person who can manage ${HEAD.name} can archive a form.`,
  archived: "This form is archived: nobody can sign up through it any more. Make a new form to take sign-ups again.",
  stale: "This form changed since you read it. Read it again, and make the change on what it says now.",
} as const;

export const FORM_RECORD_COPY = {
  about: "A sign-up form built in Forms. Its questions, words and look are changed there. What it is for is kept here: the topic, the tags, the confirmation and every sign-up.",
  aboutNotMade: "A sign-up form, built and shown by Forms. What it is for is kept here: the topic, the tags, the confirmation and every sign-up.",
  edit: "Edit in Forms",
  confirms: "Every address is confirmed by email before it joins.",
  everyone: (topic: string) => `Everyone joins ${topic}.`,
  choose: (topics: readonly string[]) => `People choose among ${topics.join(", ")}.`,
  noTopic: "No topic that is not archived.",
  topicsChosen: (topics: readonly string[]) => `People choose among ${topics.join(", ") || "its topics"}. The choice is one of the form's questions, changed in Forms.`,
  adsHint: "Asked beside a guide request that names this form, a tick never ticked for anyone. The form itself does not ask it.",
  nowhere: "Not on a page, a post or a website yet. Its own address is on Share.",
  ownAddress: "Its own address, a frame for another website and a QR code are further down, at Share it.",
  pampasHolds: (parts: readonly string[], editAddress: string | null) =>
    `Pampas builds this form, so these are changed there, not here: ${parts.join(", ")}. ${editAddress ? `Its builder: ${editAddress}. ` : ""}Nothing was changed.`,
  alwaysConfirms: "A sign-up form always confirms each address by email: anyone can type an address into a public form. Nothing was changed.",
} as const;

export const POSTS_COPY = {
  signups: "Post sign-ups in",
  destinations: "Slack, Teams or webhooks",
  signupsNamed: "everyone who signs up, with their address; on a form that asks people to confirm, once they have confirmed",
  lowScores: "Also post low scores in",
  leaveOut: "Leave out people",
  signupsLeaveOutHint: "The posts say only the form and how many: no name, no address.",
  none: "No destination by that name. Slack, Teams and webhooks are added on Settings, Connections.",
} as const;

/** Adding a destination is a manager's, and a tool's is refused while the hold is on. Taking one off is never refused. */
export const POSTS_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} makes these posts reach further (a destination added, ${POSTS_COPY.leaveOut} turned off). Taking a destination off and ${POSTS_COPY.leaveOut} on are anyone's.`,
  surveyHeld: `While the hold is on, a tool cannot make a survey post more out of ${HEAD.name} (a destination added, ${POSTS_COPY.leaveOut} turned off): a person does that on the survey's page, ${POSTS_COPY.lowScores}. Taking a destination off and ${POSTS_COPY.leaveOut} on are never held.`,
  formHeld: `While the hold is on, a tool cannot make a form post more out of ${HEAD.name} (a destination added, ${POSTS_COPY.leaveOut} turned off): a person does that on the form's page, ${POSTS_COPY.signups}. Taking a destination off and ${POSTS_COPY.leaveOut} on are never held.`,
} as const;

export const ADDRESS_FIELDS_COPY = {
  title: "Address fields",
  description: "Keep a part of the page's address with each sign-up, such as ?ref=spring or ?plan=trade, and fill a field of the person with it when that field is empty.",
  param: "In the address",
  field: "Fills the field",
  add: "Add an address field",
  remove: (param: string) => `Remove ${param || "this address field"}`,
} as const;

export const FORM_ASK_REFUSE = {
  ask: 'A field is asked "always", "unknown" (only when we do not know it) or "from_signup" (from their Nth sign-up on this form, with from_signup).',
  fromSignup: (label: string) => `Say from which sign-up ${label} is asked: from_signup is a whole number from 2 to 20.`,
  newAtOnce: "New questions at a time is a whole number from 1 to 5, or empty to ask every field every time.",
} as const;

export const SIGNUP_STATE_COPY: Readonly<Record<SignupState, { label: string; tone: Tone; short: string }>> = {
  pending: { label: "Waiting for confirmation", tone: "info", short: "Waiting" },
  confirmed: { label: "Confirmed", tone: "success", short: "Confirmed" },
  expired: { label: "Link expired", tone: "quiet", short: "Expired" },
};
export const SIGNUP_STATES = Object.keys(SIGNUP_STATE_COPY) as SignupState[];

export const FORM_CONFIRM_COPY = {
  defaultOn: "New forms are set to confirm. Every sign-up through a form is confirmed by email before it joins.",
  defaultOff: "New forms are not set to confirm. Every sign-up through a form is confirmed by email before it joins all the same.",
} as const;

export const SIGNUP_BLOCK_COPY: Readonly<Record<SignupBlock, string>> = {
  bounced: "Not mailed: the address bounced before and is on the do-not-mail list.",
  complained: "Not mailed: the address marked an email as spam and is on the do-not-mail list.",
  manual: "Not mailed: a person put the address on the do-not-mail list.",
  fennec: "Not mailed: the address is on Fennec's do-not-mail list.",
};

export const MAIL_PROBLEM_COPY: Readonly<Record<string, string>> = {
  mail_off: "Not sent: no mail service is set up on this server.",
  no_sender: "Not sent: there is no sender. Add one on Settings, Sending.",
  refused: "Not sent: the mail service did not take it.",
};

export const FORM_MAIL_COPY = {
  mailOff: `No mail service is set up, so the confirmation email cannot go and this form takes no sign-ups. Set up mail, or, if you mean to, turn confirmation off: then a sign-up subscribes at once, without proof the address is theirs.`,
  noSender: "There is no sender, so the confirmation email cannot go and this form takes no sign-ups. Add a sender on Settings, Sending: the confirmation comes from your default sender.",
} as const;

export function topicList(names: readonly string[]): string {
  const q = names.map((n) => `‘${n}’`);
  return q.length <= 1 ? (q[0] ?? "our emails") : `${q.slice(0, -1).join(", ")} and ${q.at(-1)}`;
}

/** The wording a new form starts with, which its writer may change. Kept exactly as shown once saved. */
export function defaultWording(company: string, topics: readonly string[]): string {
  const what = topics.length ? topics.join(" and ") : "emails";
  return `Yes, send me ${what} from ${company} by email. I can unsubscribe at any time with the link in every email.`;
}

/** Nothing serves the practice Pampas's address to a browser, so the block draws the practice form itself. */
export const PRACTICE_PAMPAS_BLOCK_COPY = {
  chip: "Practice",
  line: "A form of the practice Pampas of this demo, drawn here in its place: it takes no answers, and nothing is sent.",
  firstName: "First name",
  lastName: "Last name",
  company: "Company",
  send: "Send",
} as const;

/** The public page's words. Nothing here depends on the address: the page never says what Growth knows about one. */
export const PUBLIC_FORM_COPY = {
  email: "Email address",
  emailError: "Enter your email address, like name@example.com.",
  consentError: "Tick the box to agree, so we can send it.",
  topicsError: "Choose at least one.",
  required: "Fill this in.",
  tooLong: `Keep it under ${FORM_LIMITS.answer} characters.`,
  checkTitle: "Check your inbox",
  check: (email: string) => `To finish, open the email we sent ${email ? `to ${email}` : "you"} and press its button. The link works for ${FORM_LIMITS.confirmDays} days.`,
  doneTitle: "You are signed up",
  defaultMessage: "Thank you for signing up.",
  /**
   * After a sign-up on a form without confirmation, the same words for every address, so nothing says what is known
   * about one.
   */
  mayConfirm: "If you unsubscribed before, or this address was already ours, we may have sent you an email to confirm.",
  closed: { title: "Sign-ups are paused", body: "This form cannot take sign-ups just now. Try again later." },
  archived: { title: "This sign-up has closed", body: "This form no longer takes sign-ups." },
  tooMany: { title: "Too many sign-ups from here", body: "Wait a minute, then try again." },
  notFound: { title: "There is no sign-up here", body: "The address may have been cut short when it was copied. Open the link again." },
  choose: "Choose what you get",
  captcha: "Confirm you are a person, then sign up again.",
  /** What the old address a form once posted to answers (410): the form on the page is an old copy. */
  moved: { title: "This form has moved", body: "Load the page again to sign up." },
} as const;

export const CONFIRM_COPY = {
  title: (topics: string) => `Confirm your sign-up to ${topics}`,
  body: (email: string) => `Press the button to confirm that ${email} is yours and that you want these emails.`,
  button: "Confirm my sign-up",
  again: "Nothing was confirmed. Press the button again to confirm your sign-up.",
  doneTitle: "You are signed up",
  done: (topics: string, company: string) => `Thank you. ${company} will send you ${topics} by email. Every email has a link to unsubscribe.`,
  expiredTitle: "This link has expired",
  expired: `Confirmation links work for ${FORM_LIMITS.confirmDays} days. Sign up again and you will get a new one.`,
} as const;

export const FORM_MEASURE_REFUSE = 'A field\'s measures is "heard" (How did you hear about us?), on an attribute field only.';
