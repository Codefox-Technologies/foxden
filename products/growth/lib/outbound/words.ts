import type { AddressVerdict, EnrolmentStopReason } from "@/lib/db/schema";
import { HEAD } from "@/lib/brand/head";
import type { MergeField } from "./definition";
import { countryName } from "./regions";

/** Migration 0320 makes the same list the setting's default, so the two must match. */
export const DEFAULT_STOP_WORDS: readonly string[] = [
  "unsubscribe",
  "remove me",
  "take me off",
  "stop emailing",
  "stop contacting",
  "do not contact",
  "don't contact me",
  "opt out",
  "leave me alone",
  "no more emails",
  "uitteken",
  "verwyder my",
  "moenie my kontak nie",
  "los my uit",
  "désabonner",
  "désinscrire",
  "retirez-moi",
  "ne me contactez plus",
  "abmelden",
  "austragen",
  "entfernen sie mich",
  "kontaktieren sie mich nicht",
  "darme de baja",
  "dar de baja",
  "no me contacte",
  "no me escriba",
  "descadastrar",
  "cancelar inscrição",
  "remova-me",
  "não me contate",
];

export const REGION_NAMES: Readonly<Record<string, string>> = {
  "*": "Everywhere",
  EU: "Other EU members",
  GB: "United Kingdom",
  DE: "Germany",
  FR: "France",
  US: "United States",
  CA: "Canada",
  ZA: "South Africa",
  AU: "Australia",
};

/** Its name here, else the country's English name, else its two letters. */
export const regionName = (region: string): string => REGION_NAMES[region] ?? countryName(region) ?? region;

export const RULE_WORDS = {
  linkedinAskFirst: "Skipped: your rule asks first, and the one message asking goes by email, never on LinkedIn.",
  /** Also in migration 0321's `*` version 1. */
  everywhere: "Everywhere: cold email allowed. Every message says who it is from and how to stop.",
  noCold: (region: string, name: string) => `${regionName(region)}, as your rule says: no cold messages without consent. ${name} is left out.`,
  noCustomers: (region: string, name: string) => `${regionName(region)}, as your rule says: no messages to customers. ${name} is left out.`,
  personalAddress: (region: string) => `${regionName(region)}, as your rule says: a personal address. No cold message without their agreement.`,
  soleTrader: (region: string) => `${regionName(region)}, as your rule says: a sole trader or partnership. No cold message without their agreement.`,
  individual: (region: string, name: string) => `${regionName(region)}, as your rule says: ${name} writes as a person, not a company. No cold message without their agreement.`,
  /** Nobody could tell the person's company is a company, under a rule that counts that as a person. */
  notACompany: (region: string, company: string | null, name: string) =>
    `${regionName(region)}, as your rule says: we could not tell that ${company ?? `${name}'s company`} is a company. ${region === "GB" ? "Check it at Companies House, or say so." : "Say so on their prospect."}`,
  notAboutTheirJob: (region: string, name: string) => `${regionName(region)}, as your rule says: the message must be about their job, and ${name}'s title does not match this sequence's fit.`,
  needsPublished: (region: string, name: string) =>
    `${regionName(region)}, as your rule says: it needs where their address was published, and the message must be about their job. Add the page, or leave ${name} out.`,
  askWaiting: (region: string, name: string) => `${regionName(region)}, as your rule says: one message asking whether ${name} agrees has gone. Nothing more unless they say yes.`,
  saidNoToAsk: (region: string, name: string) => `${regionName(region)}, as your rule says: ${name} said no when asked. Nothing more goes to them.`,
  noAnswerToAsk: (region: string, name: string) => `${regionName(region)}, as your rule says: ${name} did not answer the one message asking first. They are not asked again.`,
};

export const RULES_COPY = {
  title: "Outreach rules",
  description: "What every outreach message carries, and the rules you switch on for some countries.",
  presetsLine: "A ready rule for this country, with the sources it was read from. Your company decides whether it applies to you.",
  manage: `Only a person who can manage ${HEAD.name} can change outreach rules.`,
  noPreset: "There is no ready rule for that region. The regions with one are GB, DE, FR, EU, US, CA, ZA and AU.",
  alreadyOn: (region: string) => `${regionName(region)} already has a rule. Change it on its page.`,
  looserPreset: (region: string) => `The ${regionName(region)} rule would allow more than the rule that applies there now. Switch it on on Outreach rules.`,
  badRegion: "A region is a country's two letters, EU, or * for everywhere.",
  badRule: (where: string, why: string) => `That rule does not read at ${where}: ${why}`,
  otherRegion: "That rule is for another region than the one you are changing.",
  askNeedsWords: "A rule that asks once needs the words of its ask.",
  noteNeeded: "Say who checked it and what they read, in a line.",
  noteTooLong: "Keep the note to 500 characters.",
  badFile: "That is not a Library file's id.",
  notOn: (region: string) => `No rule of its own is on for ${regionName(region)}: it follows the default.`,
  looserByTool: "Loosen a rule on its page.",
  offByTool: "Turn a rule off on its page.",
  defaultStays: "The default rule cannot be turned off. Change it instead.",
};

export const RULE_KIND_WORDS: Readonly<Record<string, string>> = {
  opt_out: "Allowed, with the way to stop",
  role_relevant: "Allowed only about their job",
  published_relevant: "Allowed only where their address was published",
  ask_once: "One message asking first",
  consent: "Only with their agreement",
  never: "Never",
};

export const RULE_PARTS = {
  cold_named: "Cold email to a person at their company",
  cold_role: "Cold email to a role address (info@, sales@)",
  cold_individual: "Cold email to a sole trader or a personal address",
  unknown_subscriber: "When nobody could tell their company is a company",
  as_individual: "Count them as a person",
  as_corporate: "Count them as a company",
  customer: "Messages to customers",
  allowed: "Allowed",
  not_allowed: "Refused",
  enquired_months: "An enquiry counts for",
  no_limit: "No limit",
  months: (n: number) => (n === 1 ? "1 month" : `${n} months`),
  tracking: "Tracking",
  tracking_allowed: "As each sequence sets it",
  tracking_never: "Never, for people under this rule",
  stop_days: "Days the sources say a stop may take",
} as const;

export const MERGE_FIELD_WORDS: Readonly<Record<MergeField, string>> = {
  first_name: "Their first name",
  last_name: "Their last name",
  company: "Their company",
  title: "Their job title",
  reason: "Why you are writing to them",
  line: "Their own line",
  sender_first_name: "Your first name",
  sender_name: "Your name",
  booking_link: "Your booking link",
  source_line: "Where you found their details",
};

export const RULE_CARRY_WORDS: Readonly<Record<string, string>> = {
  postal_address: "Your postal address",
  contact_details: "A phone number, email or web address",
  ad_notice: "A line saying it is a sales message",
  source_line: "Where you found their details, in the first message",
  objection_line: "The objection line, set apart",
  privacy_link: "A link to your privacy notice",
  consent_ask: "The words of the one ask",
};

export const RULE_PAGE = {
  everywhere: "Everywhere",
  everywhereLine: "The rule every region without one of its own follows.",
  yourRules: "Your rules",
  yourRulesLine: "The countries with a rule of their own.",
  presets: "Rules you can switch on",
  presetsLineSwitch: "Switch on",
  sources: "Sources",
  readAt: (read: string) => `read ${read}`,
  change: "Change",
  changeTitle: "Change this rule",
  changeLine: "A change that allows less applies at once. A change that allows more anywhere is a manager's on this page, and a tool is refused it.",
  save: "Save",
  turnOff: "Turn off",
  turnOffTitle: "Turn off this rule",
  turnOffLine: (region: string) => `${regionName(region)} would follow the default again. Its versions stay as the record.`,
  turnOffConfirm: "Turn off",
  noteTitle: "Note who checked it",
  noteLine: "A record only: it changes nothing about sending, and nothing waits for it.",
  noteLabel: "Who checked it and what they read",
  noteFile: "A Library file kept with it (a letter, an assessment)",
  noteSave: "Save the note",
  checkedBy: (who: string) => `Checked by ${who}`,
  history: "Version history",
  historyLine: "Every change, who made it and through what. Turning a rule off ends its versions; they stay here.",
  version: "Version",
  ended: "ended",
  via: { screen: "on screen", tool: "through a tool", migration: "when it was set up" } as const,
  presetFrom: (preset: string) => `From the ${regionName(preset)} preset`,
  switchedOnBy: (who: string) => `Switched on by ${who}`,
  changedBy: (who: string | null, via: "migration" | "screen" | "tool") => (who ? `Changed by ${who}, ${RULE_PAGE.via[via]}` : `As ${HEAD.name} set it up`),
  noRuleOfItsOwn: (region: string) => RULES_COPY.notOn(region),
  theRecord: "The record",
  appliesNow: (region: string) => `The rule that applies to ${regionName(region)} is this one.`,
};

export const STOP_REASON_WORDS: Readonly<Record<EnrolmentStopReason, string>> = {
  replied: "Replied",
  booked: "Booked a meeting",
  opted_out: "Asked to stop",
  suppressed: "On the do-not-mail list",
  bounced: "Their address bounced",
  company_replied: "Someone at their company replied",
  in_deal: "In a deal now",
  removed: "Taken out of the sequence",
  left_out: "Left out by a rule",
  fennec_gone: "No longer in Fennec",
  mailbox_removed: "Their mailbox was removed",
  asked_once_no_answer: "No answer to the one ask",
  rule: "Stopped by a rule",
  person: "Stopped by a person",
  talked: "Talked on the phone",
};

/** The sequence stays stopped after a cancel; a person may add them again. */
export const BOOKING_WORDS = {
  booked: "Booked",
  moved: "Moved",
  cancelled: "Cancelled",
  bookedOn: "Booked through the email's link",
  movedTo: "Moved to",
  cancelledOn: "Booking cancelled",
  by: { guest: "by them", host: "by the host" } as const,
  stillStopped: "The sequence stays stopped. Add them again to write to them.",
};

export const CHANGED_SINCE = {
  sequence: "This sequence changed since you opened it. Look at it again.",
  enrolment: "This person's first message changed since you opened it. Look at it again.",
  reply: "This reply changed since you opened it. Look at it again.",
};

const FALLBACK_EXAMPLE: Readonly<Record<string, string>> = { first_name: "there", last_name: "", company: "your company", title: "your team", booking_link: "reply to this email" };

export const CHECK_WORDS = {
  noSubject: (place: string) => `${place}: a new thread needs a subject.`,
  fakeReply: (place: string) => `${place}: a first email that pretends to be a reply misleads the reader. Write a plain subject.`,
  plainText: (place: string) => `${place}: outreach email is plain text, with no pictures or attachments. Take the picture out.`,
  unknownField: (place: string, field: string) =>
    `${place}: {{${field}}} is not a field. Use first_name, last_name, company, title, reason, line, sender_first_name, sender_name, booking_link or source_line.`,
  noFallback: (place: string, field: string) => `${place}: {{${field}}} needs a fallback for people without one, such as {{${field}|${FALLBACK_EXAMPLE[field] ?? "words"}}}.`,
  noNote: (place: string) => `${place}: write the note the member sends.`,
  spamPhrase: (place: string, phrase: string) => `${place}: ${phrase} reads as spam to mail filters.`,
  manyLinks: (n: number) => `Your first email has ${n} links; one is plenty.`,
  longFirst: (n: number) => `Your first email is ${n} words: under 120 reads as a person's own note.`,
  promoNote: (place: string) => `${place}: LinkedIn asks that invitations are not used to promote to people you do not know. Leave the link and the price out.`,
  tracking: "Tracking makes cold mail look like bulk mail. Expect fewer of these in the inbox.",
  noMailbox: "Choose a mailbox to send from.",
  mailboxGone: "A mailbox this sequence sends from was removed. Choose another.",
  mailboxNotActive: (address: string) => `${address} is not sending: resume it on its page, or take it out of this sequence.`,
  domainFailing: (address: string) => `${address} is on a domain that does not pass its checks. Check it on Settings, Outreach.`,
  callsNeedCape: "Calls need Cape. Link it in Foxden Admin, or remove the step.",
  whatsappNeedsCulpeo: "WhatsApp messages go through Culpeo. Link it in Foxden Admin, or remove the step.",
};

export const SEQUENCE_REFUSE = {
  notFound: "No sequence has that id: list_sequences names them.",
  archived: "This sequence is archived: duplicate it to use its steps again.",
  badStarter: "Start from new_site_openings, after_demo_request, lost_deals, after_event, warm_follow_up or blank.",
  badZone: "Give the time zone as a name from the time zone list, such as America/New_York.",
  nameEmpty: "Give the sequence a name.",
  nameLong: "A sequence's name is at most 120 characters.",
  descriptionLong: "A sequence's description is at most 500 characters.",
  dailyNew: "People starting a day is a whole number from 1 to 200.",
  noteLong: "A note is at most 500 characters.",
  changed: CHANGED_SINCE.sequence,
  print: "Give the fingerprint you read (get_sequence answers it), so what starts is what was read.",
  manage: `Only a person who can manage ${HEAD.name} starts or publishes a sequence.`,
  started: "This sequence has started already: publish its changes instead.",
  notStarted: "This sequence has not started yet: start it instead.",
  noDraft: "There are no changes to publish: edit the sequence first.",
  alreadyAsked: "It waits for a person already: they let it go, or send it back, on its page.",
  notWaiting: "Nothing waits for a person on this sequence.",
  onItsPage: "A person lets it go, or sends it back, on the sequence's page.",
  resume: `Only a person who can manage ${HEAD.name} resumes a sequence.`,
  resumeHold: "While asks through a tool wait for a person, a person resumes a sequence on its page: mail goes again to everyone in it.",
  resumeOnly: "Only a paused sequence can be resumed.",
  loosen: `Only a person who can manage ${HEAD.name} raises a started sequence's daily limit or lets rules and journeys add people to it.`,
  loosenHold: "While asks through a tool wait for a person, a person raises a started sequence's daily limit or lets rules and journeys add people, on its page. Lowering the limit or turning entries off is anyone's.",
  pauseOnly: "Only a live sequence can be paused.",
  archive: `Only a person who can manage ${HEAD.name} archives a sequence.`,
  archiveBusy: (n: number) => `${n === 1 ? "One person is" : `${n} people are`} still in this sequence or waiting to go in. Stop them first, or let them finish.`,
  discardNothing: "There are no changes to throw away.",
  discardFirst: "This sequence has never started: archive it instead.",
};

export const OUTREACH_COPY = {
  intro: "Sequences of a few emails, a call and a LinkedIn note, to one person at a time.",
  emptyTitle: "Reach people one at a time, from mailboxes kept apart from your company's own",
  emptyHint: "A sequence writes to one person at a time and stops the moment they answer. Start from one of these.",
  noMailboxTitle: "Set up a mailbox first",
  noMailbox: "A sequence sends from an outreach mailbox on a domain kept apart from your company's own. Add the domain and connect a mailbox on Settings, Outreach.",
  newLine: "Nothing goes until a person who can manage it starts it.",
  fromNothing: "Start from nothing",
};

export const RELEASE_WORDS = {
  subtitle: "What you let go is exactly the version drawn here: a change saved since makes it stale.",
  whoDecides: `A person who can manage ${HEAD.place} decides`,
  says: (kind: "start" | "publish") =>
    kind === "start"
      ? "It goes live: people let in go through these steps from their mailbox's owner, one at a time, and stop when they reply, book or opt out."
      : "The new version goes live: each person goes on to it at their next step; nobody gets a step twice.",
};

/** The stop line is always last. A rule that is on adds its lines above it. */
export const FOOT_WORDS = {
  stopLine: (url: string) => `If you would rather not hear from me again, reply "no thanks" or use this link: ${url}`,
};

export const SEQUENCE_COPY = {
  untitled: "Untitled sequence",
  copyOf: (name: string) => `Copy of ${name}`,
  start: "Start",
  publish: (n: number) => `Publish version ${n}`,
  dayWord: (day: number) => `Day ${day}`,
  kind: { email: "Email", call: "Call in Cape", linkedin: "LinkedIn, by hand", whatsapp: "WhatsApp", task: "Task" } as Record<string, string>,
  trackingOff: "Off by default: a tracking picture and rewritten links make a person's email look like bulk mail, and more of it lands in spam. Turn on to count opens and clicks.",
  phone: "Edit sequences on a larger screen.",
};

export const VARIANT_WORDS = {
  noStep: "This sequence has no email step with that id: get_sequence names them.",
  noVersion: (key: string) => `This step has no version ${key.toUpperCase()}.`,
};

const dayWords = (at: Date): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(at);

export const ADMIT_WORDS = {
  noAddress: (name: string) => `${name} has no email address for an email step.`,
  addressCheck: (name: string, words: string) => `${name}: ${words}.`,
  doNotMail: (name: string) => `${name} is on the do-not-mail list.`,
  cameOffDoNotMail: (name: string) => `${name} was on the do-not-mail list, and no manager took them off it by hand. Signing up again, or a change in Fennec, does not open them to outreach.`,
  saidNo: (name: string, state: "withdrawn" | "refused") =>
    state === "refused" ? `${name} said no when asked. Nothing more goes to them.` : `${name} said no to outreach: nobody adds them again until a person records their yes on screen.`,
  blockedCompany: (name: string, domain: string) => `${name} is at ${domain}, a company nobody is to reach.`,
  inDealNow: (name: string, is: { customerSince: Date | null; openSince: Date | null }) =>
    `${name} ${[is.customerSince && `became a customer on ${dayWords(is.customerSince)}`, is.openSince && `has been in an open deal since ${dayWords(is.openSince)}`].filter(Boolean).join(" and ")}.`,
  inDeal: (name: string, is: { customerSince: Date | null; openSince: Date | null }): string =>
    `${ADMIT_WORDS.inDealNow(name, is)} People like that are left out unless a person adding them says to write to them anyway.`,
  inAnother: (name: string, sequence: string) => `${name} is already in ${sequence}, and one at a time is on.`,
  alreadyIn: (name: string, sequence: string) => `${name} is already in ${sequence}.`,
  reasonNeeded: (name: string) => `Every cold message needs a reason. Add why now for ${name}.`,
  refused: (_name: string, words: string) => words,
  fennecStale: (name: string) => `${name} waits for Fennec's next read: their picture is a minute or more old.`,
  notFound: (name: string) => `${name} is not a contact.`,
};

/** Replied counts people who answered in person, a request to stop included. */
export const SEQUENCE_FIGURES = {
  inNow: "In it now",
  waitingToStart: "Waiting to start",
  notStarted: (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "person waits" : "people wait"} for it to start: nobody is reached before then.`,
  /** An older Cape tells no lengths: then nothing is said of time. */
  calls: (made: number, timed: number, talk: string) =>
    `${made.toLocaleString("en-GB")} ${made === 1 ? "call" : "calls"} made in Phone` +
    (timed === 0 ? "." : timed === made ? `, ${talk} of talk time.` : `, ${talk} of talk time on the ${timed.toLocaleString("en-GB")} whose length is known.`),
} as const;

/** The stored word is never printed. */
export const BASIS_WORDS: Readonly<Record<string, string>> = { cold: "Cold", customer: "A customer", enquired: "They enquired", consented: "They agreed" };

export const ENROL_WORDS = {
  notLive: "This sequence has not started: start it before adding people.",
  archived: "This sequence is archived: nobody can be added to it.",
  noPeople: "Name the people to add, each with their contact_id.",
  empty: "Nobody was named.",
  linesFixed: "Lines are fixed once a person is let in.",
  linesHeld: "While asks through a tool wait for a person, a tool writes lines only for people who wait for a person to let them in: this person goes in without one looking.",
  lineLong: "A line is at most 300 characters.",
  manage: `Only a person who can use ${HEAD.name} lets people in.`,
  personChanged: CHANGED_SINCE.enrolment,
  print: "Give each person's print as the panel drew it (preview_enrolment answers them).",
  batchPrint: "Give the batch print the panel drew (preview_enrolment answers it).",
  notWaiting: "That person is not waiting to be let in.",
  letIn: (n: number) => (n === 1 ? "Let 1 person in" : `Let ${n.toLocaleString("en-GB")} people in`),
  released: (n: number) => (n === 1 ? "1 person is in." : `${n.toLocaleString("en-GB")} people are in.`),
  leftForLess: (n: number, why: string) => (n === 0 ? `Nobody was let in: ${why}` : `${n === 1 ? "1 person was" : `${n.toLocaleString("en-GB")} people were`} left out: ${why}`),
  sentBack: (n: number) => (n === 1 ? "Sent 1 person back, with your note." : `Sent ${n.toLocaleString("en-GB")} people back, with your note.`),
  askNote: "Asked to add them through a tool",
  dailyLimit: "its daily limit",
  stopOnlyLive: "Only someone in a sequence can be stopped.",
  resumeOnScreen: "A person resumes this on its page: a tool never resumes what was paused.",
  resumeOnlyPaused: "Only someone paused can be resumed.",
  outcomeUnknown: "Say which outcome: replied_linkedin, replied_other, booked or connected_linkedin.",
  notEnrolment: "No enrolment has that id: list_sequence_people names them.",
  noteLong: "A note is at most 500 characters.",
  evenInDeal: "Only a person adding people on screen can choose to write to a customer or someone in an open deal. Add them without that choice, and a person decides.",
  decideInDeal: (fact: string) => `${fact} They still wait: a person says to write to them anyway, or sends them back.`,
};

export const ENGINE_WORDS = {
  sequencePaused: "The sequence is paused.",
  onDoNotMail: "They are on the do-not-mail list.",
  ruleChange: "The rule that applies changed what goes: a person lets their next email go with the new lines.",
  askHasNoWords: "The rule that applies asks first, but it has no words for the ask, so nothing goes.",
  lineMissing: (name: string) => `Write ${name}'s line for this step, or skip it.`,
  mailboxNotActive: "Its mailbox is not sending: it is paused or not connected.",
  adminSilent: "Foxden Admin, which holds the company's postal address, has not answered yet: it is looked at again in a moment.",
  notRead: "Its mailbox has not been read in the last two minutes, and a mailbox that cannot read replies does not send.",
  gap: "Its mailbox sent a moment ago: the next waits for its gap.",
  supportTalking: "Support is talking to them in Culpeo: this email waits until that conversation is resolved.",
  supportSilent: "Culpeo did not say whether support is talking to them: this email is looked at again in ten minutes.",
  dayFull: "Its mailbox has sent its limit for today.",
  noDoor: "This kind of mailbox cannot send yet.",
  bounced: "The address was refused (5.1.1): they are stopped and on the do-not-mail list.",
  mailboxPaused: "Its mailbox was refused and is paused until a person resumes it.",
  rate: "The mail service asked to slow down: it goes later.",
  unreachable: "The mail service could not be reached: it goes when it can.",
  stoppedMeanwhile: "They were stopped before this email was handed over: it never went.",
  cannotGo: "This email can never go: the person, their address or its mailbox is gone.",
  inDoubt: "We could not tell whether this email went. Send it again, or skip it.",
  notInDoubt: "This email is not in doubt.",
  stillLooking: "We are still looking for this email in the mailbox's Sent folder. Send it again once a day has passed without it turning up.",
  skipped: "A person skipped this step.",
};

export const REPLY_LABEL_WORDS: Readonly<Record<"interested" | "not_now" | "wrong_person" | "left_alone" | "other", string>> = {
  interested: "Interested",
  not_now: "Not now",
  wrong_person: "Wrong person",
  left_alone: "Left alone",
  other: "Other",
};

export const UNVERIFIED_WORDS = {
  chip: "Sender not verified",
  title: "We could not verify who sent this",
  stop: "Its mail service did not show the sender's address as authenticated, so anyone could have written it. Their own sequences stopped, in case it is a real no. If you are sure it is them, press They said no: that puts the address on Do not mail and marks it in Customers.",
  reply: "Its mail service did not show the sender's address as authenticated, so anyone could have written it. Nothing stopped. Check it with the person before you act on it.",
};

export const REPLY_WORDS = {
  notFound: "No reply to outreach has that id: list_outreach_replies names them.",
  label: "Say which label: interested, not_now, wrong_person, left_alone or other.",
  leftAloneStays: "They said no, or asked to be left alone: that label stays.",
  leaveAlone: "They said no: stop all email",
  /** Admin's view finds those entries by it: new words must still match the old. */
  aiReadNo: "AI read their reply to a sales email as a no",
  aiReadNoTitle: "AI read this as a no",
  aiReadNoBody: (address: string) => `All email to ${address} has stopped, newsletters included. If AI read it wrong, a person who can manage ${HEAD.place} takes the address off Do not mail.`,
  noSuchPerson: "Nobody who can use this app has that id.",
  text: "Write the reply: at most 5,000 characters.",
  note: "A note is at most 500 characters.",
  waits: "An answer to this reply waits for its release: send it back first to change it.",
  noMailbox: "The mailbox this reply reached is gone, so nothing can be sent from it.",
  mailboxNotActive: "The mailbox this reply reached is not sending: it is paused or not connected.",
  noDoor: "This kind of mailbox cannot send yet.",
  nothingWaits: "No answer waits for a release on this reply.",
  release: `Only the mailbox's owner or a person who can manage ${HEAD.name} lets an answer go from it.`,
  print: "Give the print of the answer you read (get_outreach_reply answers it), so what goes is what was read.",
  refused: "The mail service refused the answer: nothing went.",
  unclear: "We could not tell whether your answer went. Look in the mailbox's Sent folder before you send it again.",
  asked: `It waits for the mailbox's owner or a person who can manage ${HEAD.name}, on the reply in the Inbox. Nothing is sent before then.`,
  confirmOnScreen: "Their sequences stopped. Its sender is not verified, so the address goes on Do not mail and Fennec is told only when a person confirms it on the reply in the Inbox (They said no: stop all email).",
};

export const TASK_WORDS = {
  someone: "Someone",
  notOpen: "This step is not waiting for anyone: it was done, skipped or stopped.",
  notYours: `This is someone else's step: its mailbox's owner or a person who can manage ${HEAD.name} does it.`,
  waitsConnected: "Waits until you record that you are connected on LinkedIn.",
  othersList: `Only a person who can manage ${HEAD.name} lists someone else's outreach tasks: leave user_id out for your own.`,
  noProfile: "There is no LinkedIn profile for them in Customers: find them on LinkedIn yourself.",
};

export const HELD_WORDS: Readonly<Record<string, string>> = {
  ask: "asked for through a tool",
  daily_limit: "its daily limit",
  rule_change: "a rule change",
  start: "the sequence not started",
  handover: "the handover",
  entries_off: "rules and journeys switched off",
  changed: "what goes changed since they were let in",
};

export const PRACTICE_MAILBOX_REFUSAL = "This is a practice mailbox, and this server has no test mailbox: it sends and reads nothing.";

export const ADDRESS_CHECK_WORDS: Readonly<Record<AddressVerdict, string>> = {
  ok: "Address checks out",
  invalid: "This is not an email address",
  no_mx: "Its domain cannot receive mail",
  throwaway: "A throwaway address",
  fennec_invalid: "Fennec says this address does not work",
};

export const REASON_COPY = {
  whom: "Say whom the reason is about: a person, or a company by its web domain.",
  domain: "A company is named by its web domain, like ostrander-freight.com.",
  kind: `That is not a kind of reason ${HEAD.name} keeps.`,
  length: "A reason is one short sentence, 3 to 140 characters.",
  link: "Put the link in the source, not in the words.",
  source: "A source is a web address starting with http or https.",
  ref: "A source reference is at most 200 characters.",
  noContact: `That person is not in ${HEAD.name}.`,
  fromItem: "Use as a reason to write",
  fromItemTitle: "Use this as a reason to write",
  fromItemSentence: "Say in one short sentence why now, for the person it is about. Outreach shows it beside them, and a sequence may quote it.",
  fromItemWords: "Why now",
  fromItemPerson: "Person",
  fromItemSave: "Keep the reason",
  fromItemKept: "Kept as a reason to write.",
};

export const PROSPECT_COPY = {
  answers: { reachable: "Can be reached", ask_first: "Ask first", left_out: "Left out" } as const,
  regionHow: { fennec: "From Fennec", company: "From their company", phone: "From their phone number", domain_guess: "Guessed from the address", person: "Set by a person" } as const,
  noProspect: `That person is not in ${HEAD.name}.`,
  stateByTool: "A tool may mark someone ready or not a fit, or leave them alone; the other states follow what outreach does.",
  region: "Give a country as its two letters, like GB or ZA.",
  published: "A published page is a web address starting with http or https.",
};

export const CH_COPY = {
  noKey: `Companies House is not set up: someone who manages ${HEAD.name} can add its key in Settings, Connections.`,
  keyByTool: "A Companies House key is entered on the screen, never through a tool.",
  manage: `Only someone who can manage ${HEAD.name} can change the Companies House key.`,
  keyShape: "That does not look like a Companies House key: copy it again from your account at Companies House.",
  keyRefused: "Companies House refused the key: check it in Settings, Connections.",
  query: "Give a company's name or its number at Companies House.",
  busy: "Companies House is busy (it answers at most 600 requests in five minutes). Try again in a few minutes.",
  unreachable: "Companies House did not answer. Try again shortly.",
  notFound: (q: string) => `Companies House knows no company for "${q.slice(0, 80)}".`,
};

export const AGREEMENT_COPY = {
  toolRefused: "Only a person can record that someone agreed to hear from you, on their page, with what they said: an agreement is evidence a tool must not make up.",
  saidMissing: "Say what they said, and where: the record keeps it as their agreement.",
  saidTooLong: "Keep what they said to 500 characters.",
  noContact: `That person is not in ${HEAD.name} any more.`,
};

export const ASK_COPY = {
  /** The rule's own words follow as the question. */
  title: (company: string) => `One question from ${company}`,
  answered: { title: "Your answer is already recorded", body: "Nothing about it has changed. Every message they send says how to stop." },
  answerLine: "Answer with one click here:",
  /** Each person's own is made when the ask goes. */
  linkShown: "(their own link to answer on)",
  yes: "Yes, you may contact me",
  no: "No, stop all email to me",
  thanks: {
    yes: { title: "Thank you", body: "You may hear from them now and then. Every message says how to stop." },
    no: { title: "Thank you", body: "They will send you no more email, newsletters included, and will not ask you again." },
  },
  badLink: { title: "This link does not work", body: "It may have been cut short when it was copied. Open it from the email again." },
  /** A link in a forwarded mail cannot answer for a person. */
  crossSite: "This page can only be answered from the email it came in.",
};

export const CALL_WORDS = {
  notLinked: "Cape is not linked, so this call waits. Link Cape in Foxden Admin, or skip the step.",
  capeDown: "Cape did not answer just now. The person goes on its list at the next try.",
  notInFennec: "This person is not in Fennec, so Cape has no number for them.",
  listName: (sequence: string, n: number) => `Outreach: ${sequence}, call ${n}`.slice(0, 120),
  practiceOff: "On a call list of the practice Cape, a demo's, which is off on this server: no call comes of it, and nothing is asked of any Cape.",
};

const CALL_OUTCOMES: Readonly<Record<string, string>> = {
  interested: "Interested",
  not_interested: "Not interested",
  call_back_later: "Call back later",
  wrong_number: "Wrong number",
  do_not_call: "Do not call",
  left_voicemail: "Left voicemail",
  machine_no_message: "A machine, no message",
};
export const callOutcomeWords = (key: string): string => CALL_OUTCOMES[key] ?? key.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

export const CHANNEL_ROW_WORDS = {
  call: "Call",
  whatsapp: "WhatsApp",
  onList: "On a call list in Phone",
  onListSince: "Listed",
  called: "Called",
  notCalled: "Not called",
  takenOff: "Taken off the call list",
  waiting: "Waiting",
  sentWaiting: "Sent, waiting to hear",
  delivered: "Delivered",
  sent: "Sent",
  notSent: "Not sent",
  wroteBack: "Wrote back",
  /** Said when a note exists that Cape keeps from them. */
  callerNote: "Caller's note",
  noteHidden: "The caller wrote a note. Phone shows it to whoever may open the call there.",
  noteHiddenShort: "A note, in Phone for whoever may open the call",
  todayTitle: "Calls waiting in Phone",
  todayWhat: "People your sequences put on call lists in Phone. The calls are made there, and each outcome comes back to the step.",
};

export const WHATSAPP_WORDS = {
  notLinked: "Culpeo is not linked, so this WhatsApp message waits. Link Culpeo in Foxden Admin, or skip the step.",
  culpeoDown: "Culpeo did not answer just now. The message goes at the next try.",
  noAgreement: "No WhatsApp agreement: this person has not agreed to hear from the company on WhatsApp.",
  notInFennec: "This person is not in Fennec, so Culpeo has no number for them.",
  notApproved: (name: string) => `${name} is not one of Culpeo's approved WhatsApp templates.`,
  marketingLimit: "Meta held this back: the person has had as many marketing messages as Meta allows for now. It is tried again in a day.",
  paused: (name: string) => `Meta paused the template ${name}. The step waits until it is approved again.`,
  failed: (code: string | null) => `Meta did not deliver it${code ? ` (${code.replace("meta_", "error ")})` : ""}.`,
  notSent: "Culpeo did not send this template: it was cancelled or given up there.",
  practiceOff: "Sent by the practice Culpeo, a demo's, which is off on this server: nothing more comes back about it.",
  wroteBack: "Wrote back on WhatsApp. Their message is in Culpeo, where the conversation is answered.",
};

export const HANDOVER_COPY = {
  title: "Fennec's sequences",
  enrolLostTitle: "A Fennec rule's enrol could not be taken",
  enrolLost: `For a day, a Fennec rule asked ${HEAD.name} to put someone in a handed-over sequence, but ${HEAD.name} never read that person or sequence from Fennec. Check the link to Fennec, then add them by hand.`,
  offer: (n: number, people: number) =>
    `Hand Fennec's ${n === 1 ? "sequence" : `${n} sequences`} to ${HEAD.name}${people ? `, with the ${people === 1 ? "person" : `${people} people`} in ${n === 1 ? "it" : "them"}` : ""}. Each arrives as a draft; its people go on when someone starts it.`,
  what: `Fennec no longer sends sequences: ${HEAD.name} does, from people's outreach mailboxes, and stops someone the moment they reply. Nothing is sent to the people in Fennec's sequences until they are handed over and someone starts each draft here. Once handed over, Fennec's rules that enrol or stop people ask ${HEAD.name} instead. This cannot be undone.`,
  none: `Fennec has no sequences to hand over. Make sequences in ${HEAD.name}'s Outreach.`,
  button: "Hand them over",
  confirm: "Hand Fennec's sequences over for good?",
  queued: "Handing over. The drafts appear in Outreach in a moment.",
  draftName: (name: string) => `From Fennec: ${name}`.slice(0, 120),
  draftDescription: (slug: string, unknown: string[]) =>
    `Handed over from Fennec's sequence ${slug}.${unknown.length ? ` Fields ${HEAD.name} does not have yet: ${unknown.join(", ")}.` : ""}`.slice(0, 500),
  manage: `Only someone who can manage ${HEAD.name} hands Fennec's sequences over.`,
  notLinked: `${HEAD.name} is not linked to Fennec, so there is nothing to hand over.`,
  already: "Fennec's sequences are already handed over.",
  running: "A hand-over is already on its way.",
};

/** Said only where a receipt came: a message with none stays "Delivered", never "Not read". */
export const WHATSAPP_READ_WORDS = {
  read: "Read",
  readAt: "read",
  figures: (sent: string, delivered: string, read: string | null) =>
    `WhatsApp: ${sent} sent, ${delivered} delivered${read ? `, ${read} read where the person's WhatsApp sends read receipts` : ""}.`,
};
