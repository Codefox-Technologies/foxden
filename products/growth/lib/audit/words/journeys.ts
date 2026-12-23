import type { AreaWords } from "@/lib/audit/words";

const people = (n: unknown): string => (typeof n === "number" ? (n === 1 ? "1 person" : `${n.toLocaleString("en-GB")} people`) : "some people");
const contacts = (n: unknown): string => (typeof n === "number" && n !== 1 ? `${n.toLocaleString("en-GB")} contacts` : "a contact");

const STARTER: Record<string, string> = {
  welcome: "the Welcome series starter",
  tag_drip: "the After a tag starter",
  win_back: "the Win back starter",
  sunset: "the Sunset starter",
  anniversary: "the Anniversary starter",
};

const PAUSED: Record<string, string> = {
  bounces: "too many of its emails bounced",
  complaints: "too many of its emails were marked as spam",
  provider: "the mail service refused it",
  domain: "its sending domain stopped passing its checks",
  mail_off: "no mail service is set up",
  blocked: "something it needs is missing",
};

export const journeysWords: AreaWords = {
  "journey.created": ({ meta }) => (typeof meta.starter === "string" && STARTER[meta.starter] ? `made a journey from ${STARTER[meta.starter]}` : "made a journey"),
  "journey.duplicated": () => "duplicated a journey",
  "journey.updated": ({ meta }) =>
    meta.what === "email"
      ? "changed an email in a journey's draft"
      : meta.what === "details"
        ? "renamed or described a journey"
        : meta.what === "path_kept"
          ? "kept one path of a journey's split, in its draft"
          : "changed a journey's draft",
  "journey.test_sent": ({ meta }) => `sent themselves a test of a journey's email${meta.outcome === "captured" ? ", kept in the test mailbox" : ""}`,
  "journey.asked": ({ meta }) =>
    meta.kind === "publish" ? "asked for a change to a journey to go live; it waits for a person" : "asked for a journey to start; it waits for a person",
  "journey.sent_back": () => "sent back a journey change asked for through a tool, with a reason",
  "journey.started": ({ meta }) =>
    `started a journey${typeof meta.entrants === "number" && meta.entrants > 0 ? `, that ${people(meta.entrants)} entered at once` : ""}${meta.approved ? ", that was asked for through a tool" : ""}${meta.by_agent ? ", as an agent, with no person looking first" : ""}`,
  "journey.published": ({ meta }) =>
    `published a change to a journey${typeof meta.moved === "number" ? `: ${people(meta.moved)} moved to it, ${typeof meta.stayed === "number" ? meta.stayed : 0} finish as they started` : ""}${meta.approved ? ", asked for through a tool" : ""}${meta.by_agent ? ", as an agent, with no person looking first" : ""}`,
  "journey.paused": ({ meta }) =>
    typeof meta.was === "string" && PAUSED[meta.was]
      ? `kept a journey paused that had paused itself (${PAUSED[meta.was]}): it resumes only when a person resumes it`
      : typeof meta.reason === "string" && PAUSED[meta.reason]
        ? `paused a journey: ${PAUSED[meta.reason]}`
        : "paused a journey",
  "journey.resumed": ({ meta }) =>
    meta.reason === "domain"
      ? `resumed a journey by itself: its sending domain passed two checks in a row${typeof meta.held === "number" ? `; ${meta.held === 1 ? "the 1 email" : `the ${meta.held} emails`} it held went on` : ""}`
      : "resumed a journey",
  "journey.archived": ({ meta }) => `archived a journey${typeof meta.ended === "number" && meta.ended > 0 ? `; ${people(meta.ended)} in it left it` : ""}`,
  "journey.draft_discarded": () => "discarded a change to a journey",
  "journey.contacts_removed": ({ meta }) => `took ${contacts(meta.count)} out of a journey`,
  "journey.held": ({ meta }) =>
    typeof meta.by_tool === "number" && meta.by_tool > 0
      ? `held ${people(meta.count)} back from a journey: a tool's change brought ${meta.by_tool === meta.count ? "them" : people(meta.by_tool)} in while assistants wait for a person`
      : `held ${people(meta.count)} back from a journey: more than its daily limit wanted in`,
  "journey.let_in": ({ meta }) => `let ${people(meta.count)} into a journey past its daily limit`,
  "journey.left_out": ({ meta }) => `left out ${people(meta.count)} waiting to enter a journey`,
  "journey.topics_rule_changed": ({ meta }) => (meta.off_only ? "set journeys to only take people off topics" : "let journeys put people on topics as existing customers"),
  "mail.frequency_cap_changed": ({ meta }) =>
    meta.off ? `turned the frequency cap off${typeof meta.was === "string" ? ` (it was ${meta.was})` : ""}` : `set the frequency cap to ${meta.emails === 1 ? "1 email" : `${meta.emails} emails`} in ${meta.days === 1 ? "1 day" : `${meta.days} days`}${typeof meta.was === "string" ? ` (it was ${meta.was})` : ""}`,
};
