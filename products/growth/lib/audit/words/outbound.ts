import type { ActivityLine, AreaWords } from "@/lib/audit/words";
import { regionName } from "@/lib/outbound/words";

const PAUSED: Readonly<Record<string, string>> = {
  blocked: "a provider refused a send with a block",
  bounces: "too many hard bounces",
  domain: "its domain failed two checks",
  connection: "it could not sign in or read its mail",
  person: "a person paused it",
};

const provider = (l: ActivityLine): string =>
  l.meta.provider === "google" ? "a Google mailbox" : l.meta.provider === "microsoft" ? "a Microsoft mailbox" : l.meta.provider === "smtp" ? "a mailbox on another mail service" : l.meta.provider === "practice" ? "a practice mailbox" : "a mailbox";

const mailWords: AreaWords = {
  "outreach.domain_added": () => "Added an outreach domain",
  "outreach.domain_checked": (l) => `Checked an outreach domain: ${l.meta.status === "passing" ? "it passes" : "it does not pass"}`,
  "outreach.domain_failed": () => "An outreach domain stopped passing its checks",
  "outreach.domain_removed": () => "Removed an outreach domain",
  "outreach.mailbox_connected": (l) => `Connected ${provider(l)} for outreach`,
  "outreach.mailbox_paused": (l) => `Paused an outreach mailbox: ${PAUSED[String(l.meta.reason)] ?? "it was paused"}`,
  "outreach.mailbox_resumed": () => "Resumed an outreach mailbox",
  "outreach.mailbox_removed": (l) => `Removed an outreach mailbox${typeof l.meta.waiting === "number" && l.meta.waiting > 0 ? `; ${l.meta.waiting} ${l.meta.waiting === 1 ? "person waits" : "people wait"} for another` : ""}`,
  "outreach.mailbox_changed": (l) => (l.meta.what === "connection" ? "Changed an outreach mailbox's connection" : "Changed an outreach mailbox's signature or limit"),
  "outreach.mailbox_read_from_end": () => "An outreach mailbox's folder was renumbered: reading started again from its end",
  "outreach.limits_changed": (l) => (l.meta.ceiling === null ? "Set an outreach mailbox to the workspace's ceiling" : `Set an outreach mailbox's ceiling to ${l.meta.ceiling} a day`),
  "outreach.settings_changed": () => "Changed outreach's settings",
};

/** Only ids, versions and counts reach these words: never a rule's words or what a person noted. */
const the = (meta: Record<string, string | number | boolean | null>): string => `the ${regionName(String(meta.region ?? "*"))} outreach rule`;

const STARTER: Record<string, string> = {
  new_site_openings: "the New site openings starter",
  after_demo_request: "the After a demo request starter",
  lost_deals: "the Lost deals starter",
  after_event: "the After an event starter",
  warm_follow_up: "the Warm follow-up starter",
};

const version = (meta: Record<string, unknown>) => (typeof meta.version === "number" ? ` (version ${meta.version})` : "");

const evenInDeal = (n: unknown): string => (Number(n) > 0 ? `, ${Number(n)} of them although they are a customer or in an open deal` : "");

export const outboundWords: AreaWords = {
  ...mailWords,
  "outreach.rule_switched_on": ({ meta }) => `switched on ${the(meta)} from its preset (version ${meta.version})`,
  "outreach.rule_changed": ({ meta }) => `changed ${the(meta)} (version ${meta.version}, ${meta.direction === "tighter" ? "allowing less" : "allowing more"})`,
  "outreach.rule_turned_off": ({ meta }) => `turned off ${the(meta)}`,
  "outreach.rule_checked_noted": ({ meta }) => `noted who checked ${the(meta)}${meta.file ? ", with a Library file" : ""}`,
  "outreach.agreement_granted": ({ meta }) => `recorded a ${String(meta.channel ?? "outreach")} agreement from the one ask's page`,
  "outreach.agreement_refused": ({ meta }) => `recorded a no on the one ask's page (${String(meta.channel ?? "outreach")})`,
  "outreach.reason_added": () => "added a reason to write",
  "outreach.fit_created": () => "made a fit",
  "outreach.fit_changed": () => "changed a fit",
  "outreach.fit_archived": () => "archived a fit",
  "outreach.prospect_marked": ({ meta }) => (meta.state === "left_alone" ? "left a prospect alone" : meta.state === "not_a_fit" ? "marked a prospect not a fit" : meta.state === "ready" ? "marked a prospect ready" : "put a prospect back to new"),
  "outreach.prospect_facts_set": () => "set what a rule reads about a prospect",
  "outreach.prospects_brought_in": ({ meta }) => `brought in ${meta.imported} ${meta.imported === 1 ? "person" : "people"} through Fennec (${meta.credits} credits)`,
  "outreach.companies_house_key_set": () => "set the Companies House key",
  "outreach.companies_house_key_removed": () => "removed the Companies House key",
  "outreach.agreement_recorded": ({ meta }) => `recorded that a person said yes to ${meta.channel === "whatsapp" ? "WhatsApp messages" : "outreach"}`,
  "outreach.agreement_withdrawn": ({ meta }) => `recorded that a person withdrew their yes to ${meta.channel === "whatsapp" ? "WhatsApp messages" : "outreach"}`,
  "outreach.handover_started": ({ meta }) => (meta.via === "tool" ? "started handing Fennec's sequences over, through a tool" : "started handing Fennec's sequences over"),
  "outreach.handover_done": ({ meta }) => `made a draft from one of Fennec's sequences, with ${meta.people === 1 ? "1 person" : `${meta.people} people`} waiting for its start`,
  "outreach.sequence_saved": ({ meta }) =>
    meta.discarded
      ? "discarded a change to an outreach sequence"
      : typeof meta.from === "string"
        ? "copied an outreach sequence"
        : typeof meta.starter === "string"
          ? `made an outreach sequence${STARTER[meta.starter] ? ` from ${STARTER[meta.starter]}` : ""}`
          : "changed an outreach sequence",
  "outreach.sequence_asked": ({ meta }) => `asked for an outreach sequence to start or publish${version(meta)}; it waits for a person`,
  "outreach.sequence_sent_back": ({ meta }) => `sent back an outreach sequence asked for through a tool${version(meta)}, with a note`,
  "outreach.sequence_started": ({ meta }) => `started an outreach sequence${version(meta)}`,
  "outreach.sequence_published": ({ meta }) => `published a change to an outreach sequence${version(meta)}`,
  "outreach.sequence_paused": () => "paused an outreach sequence",
  "outreach.sequence_resumed": () => "resumed an outreach sequence",
  "outreach.sequence_archived": () => "archived an outreach sequence",
  "outreach.people_added": ({ meta }) =>
    `added people to an outreach sequence: ${meta.entered === 1 ? "1 entered" : `${meta.entered} entered`}` +
    (Number(meta.waiting) > 0 ? `, ${meta.waiting === 1 ? "1 waits" : `${meta.waiting} wait`}` : "") +
    (Number(meta.leftOut) > 0 ? `, ${meta.leftOut === 1 ? "1 was left out" : `${meta.leftOut} were left out`}` : "") +
    evenInDeal(meta.evenInDeal),
  "outreach.people_released": ({ meta }) => `let ${meta.released === 1 ? "1 person" : `${meta.released} people`} into an outreach sequence` + evenInDeal(meta.evenInDeal),
  "outreach.people_sent_back": ({ meta }) => `sent ${meta.n === 1 ? "1 person" : `${meta.n} people`} back from an outreach sequence, with a note`,
  "outreach.lines_set": () => "wrote a person's lines in an outreach sequence",
  "outreach.enrolment_stopped": () => "stopped a person's outreach enrolment",
  "outreach.enrolment_removed": () => "took a person out of an outreach sequence",
  "outreach.step_sent_again": () => "sent an outreach email again that could not be told to have gone",
  "outreach.step_skipped": () => "skipped a step of a person's outreach sequence",
  "outreach.opted_out": () => "stopped hearing from outreach, from the stop link",
  "outreach.reply_labelled": ({ meta }) => `labelled a reply to outreach (${meta.label})`,
  "outreach.reply_assigned": () => "gave a reply to outreach to someone",
  "outreach.reply_status": ({ meta }) => (meta.status === "done" ? "marked a reply to outreach done" : "opened a reply to outreach again"),
  "outreach.reply_asked": ({ meta }) => (meta.via === "tool" ? "asked through a tool to answer a reply to outreach" : "asked to answer a reply to outreach"),
  "outreach.reply_sent_back": () => "sent back an answer to a reply to outreach, with a note",
  "outreach.reply_sent": () => "answered a reply to outreach",
  "outreach.left_alone": () => "left someone alone in outreach: stopped everywhere and on the do-not-mail list",
  "outreach.task_done":({ meta }) => (meta.via === "tool" ? "marked an outreach task done, through a tool" : "marked an outreach task done"),
  "outreach.enrolment_paused": () => "paused a person's outreach enrolment",
  "outreach.enrolment_resumed": () => "resumed a person's outreach enrolment",
  "outreach.outcome_recorded": ({ meta }) => `recorded what happened with a person in an outreach sequence (${meta.outcome})`,
};
