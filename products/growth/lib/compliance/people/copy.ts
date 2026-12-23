import { HEAD } from "@/lib/brand/head";
import { valueWords } from "@/lib/reports/words";
import { dayWords } from "@/lib/time/words";

export const PERSON_COPY = {
  title: "A person's data",
  blurb: "Find everything kept about one person, by their email address and any social handles. Their address is never kept in the activity log or put in a link.",
  email: "Their email address",
  emailHint: "Matched as one mailbox: upper and lower case, a +tag and Gmail's dots are the same person.",
  handles: "Their social handles",
  handlesHint: "One a line, the network then the handle: bluesky:ana.bsky.social, mastodon:ana@social.example.",
  find: "Find",
  recordBlurb: "Each part of the app that keeps something about them, with how many and from when to when.",
  nothingIn: (name: string) => `Nothing in ${name}`,
  count: (n: number) => (n === 1 ? "1 item" : `${n} items`),
  outsideTitle: "Copies outside this app",
  outsideBlurb: "What was sent out that this app cannot reach: the person's request covers these too.",
  outsideNone: "Nothing was sent out about them.",
  export: "Export",
  exportLine: "Give this file to the person. It holds what this app keeps; copies outside it are listed at its end.",
  handledBefore: (what: string) => `A request about this mailbox was handled before: ${what}`,
  expired: "That search expired after an hour. Search again.",
  refExpired: "That ref is not one find_person_data answered, or it ended after an hour: find the person again.",
  refuse: `Only a person who can manage ${HEAD.name} finds, exports or erases a person's data.`,
  noArea: "No part of the app is called that: find_person_data names each section.",
} as const;

export const ERASE_COPY = {
  sayWhy: "Say why it goes back: the asker reads it.",
  reasonLong: "Keep the reason under 300 characters.",
  title: "Erase or stop",
  blurb: "Erase everything above, or stop one thing: each stop is recorded where it applies and never waits.",
  erase: "Erase",
  confirmTitle: "Erase everything kept about them?",
  goes: (lines: string) => `This goes: ${lines}.`,
  stays: "Their address stays on Do not mail, so nothing mails them again.",
  platforms: "Each ad platform's list is sent their removal at the next removal run; an audience a person paused sends none until it is resumed. Each platform keeps its own records under its terms.",
  fennecLeft: (name: string) =>
    `${name}'s contact is managed in Fennec, so it stays here with what is tied to it: erase them in Fennec. When Fennec drops the contact, this app archives its copy and tells you; erase it here then. Everything else this app holds about them is erased now.`,
  received: "Request received on",
  receivedHint: "Optional: kept with the record, so it shows how long the answer took.",
  receivedBad: "The date the request was received is a day, such as 2026-12-05.",
  receivedFuture: "The date the request was received cannot be after today.",
  erased: (n: number, left: number) =>
    left
      ? `Erased what this app held about them${n ? `, ${n === 1 ? "1 contact" : `${n} contacts`} with it` : ""}. ${left === 1 ? "1 contact is" : `${left} contacts are`} managed in Fennec and ${left === 1 ? "stays" : "stay"} until erased there; when Fennec drops ${left === 1 ? "it" : "them"}, this app archives its copy and tells you.`
      : `Erased${n ? `: ${n === 1 ? "1 contact" : `${n} contacts`}` : ""}.`,
  askerTold: (who: string, left: number) =>
    left ? `${who} erased what this app held about the person you asked about; their contact is managed in Fennec, to be erased there` : `${who} erased the person you asked about`,
  changed: "What is kept about them changed since this page was drawn. Look again, then erase.",
  refuse: `Only a person who can manage ${HEAD.name}, on the person's page, erases a person's data.`,
  askWaits: `Erasing a person never happens through a tool: it waits for a person who can manage ${HEAD.name} to press Erase on the person's page.`,
  askTitle: "Erase a person's data",
  asks: "Erase everything kept about one person",
  where: "Nothing leaves the company; the person's page shows what goes",
  askOpen: "Open the person's page",
  sentBack: "Sent back. Nothing was erased.",
  notWaiting: "That ask no longer waits.",
  stopsTitle: "Stops",
  stopEverything: "Stop everything",
  stopped: (what: string) => `${what.charAt(0).toUpperCase()}${what.slice(1)}.`,
  nothingToStop: "Nothing here applies to them.",
} as const;

export const PERSON_KIND_WORDS: Readonly<Record<string, string>> = {
  contact: "Contact",
  do_not_mail: "Do not mail",
  topic: "Topic",
  consent: "Consent",
  sign_up: "Sign-up",
  email: "Email sent",
  email_event: "Open or click",
  journey: "Journey",
  browser: "Remembered browser",
  visit: "Visit",
  touch: "Touch",
  objection: "Stopped connecting visits",
  ads_answer: "Ads answer",
  ads_answer_change: "Ads answer given",
  ads_answer_waiting: "Ads answer waiting for a confirmed address",
  segment: "Segment",
  import_problem: "Import line refused",
  bounce_report: "Bounce",
  address_health: "Address's bounces",
  fennec_task: "Task sent to Fennec",
  ad_click: "Ad click id",
  ad_audience: "Ad audience",
  ad_audience_held: "Held from an ad audience",
  guide_request: "Guide asked for",
  survey_answer: "Survey answer",
  testimonial: "Quote",
  referral_made: "Referred someone",
  referred_by: "Was referred",
  referral_invite: "Invited by a referrer",
  studio_draft: "Studio draft quoting them",
  release: "Agreement to be quoted",
  mention: "Mention",
  forgotten: "Forgotten author",
};

export const kindWords = (kind: string): string => PERSON_KIND_WORDS[kind] ?? kind.replace(/_/g, " ");

export const ID_SHAPE = /^[a-z]{3}_[A-Za-z0-9]{16}$/u;

/** One left empty reads "no address kept", never "ip null". */
const NO_ADDRESS_KEYS = new Set(["ip", "ip_address"]);

const BY_WORDS: Readonly<Record<string, string>> = { growth: HEAD.name, fennec: "Fennec" };

/**
 * A row's other fields in one line, for the page: "State: confirmed, form: Newsletter". A stored id reads as the name
 * of what it names, or is left out when it names nothing a person reads. The export file keeps every value as it is
 * stored.
 */
export function detailsOf(row: Readonly<Record<string, unknown>>, max = 240, names: ReadonlyMap<string, string> = new Map()): string {
  const empty = (v: unknown) => v === null || v === "" || v === false || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && Object.keys(v).length === 0);
  const keyWords = (k: string) => k.replace(/_id$/u, "").replace(/_/g, " ");
  // Null: nothing to say. The file keeps the value whole.
  const said = (k: string, v: unknown): string | null =>
    typeof v === "string"
      ? ID_SHAPE.test(v)
        ? (names.get(v) ?? null)
        : /^\d{4}-\d{2}-\d{2}(?:$|[ T]\d{2}:)/u.test(v)
          ? dayWords(v.slice(0, 10))
          : k.endsWith("_by") && BY_WORDS[v]
            ? BY_WORDS[v]!
            : /^[a-z]+(?:_[a-z]+)+$/u.test(v)
              ? v.replace(/_/g, " ")
              : valueWords(k === "source" && row.kind === "contact" ? "joined_by" : k, v)
      : v === true
        ? "yes"
        : Array.isArray(v)
          ? v.map((x) => said(k, x)).filter((x) => x !== null).join(", ") || null
          : typeof v === "object" && v !== null
            ? `(${Object.entries(v)
                .map(([kk, x]) => (NO_ADDRESS_KEYS.has(kk) && (x === null || x === "") ? "no address kept" : empty(x) ? null : ((w) => (w === null ? null : `${keyWords(kk)} ${w}`))(said(kk, x))))
                .filter((x) => x !== null)
                .join("; ")})`
            : String(v);
  const parts = Object.entries(row)
    .filter(([k, v]) => k !== "kind" && k !== "at" && !empty(v))
    .map(([k, v]) => [keyWords(k), said(k, v)] as const)
    .filter(([, w]) => w !== null && w !== "()")
    .map(([k, w]) => `${k}: ${w}`);
  const line = parts.join(", ");
  const cut = line.length > max ? `${line.slice(0, max - 1)}…` : line;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

export const PERSON_ACTION_WORDS: Readonly<Record<string, string>> = {
  "compliance.person_exported": "exported",
  "compliance.person_erased": "erased",
  "compliance.person_stopped": "stops recorded",
  "compliance.erase_asked": "an erase asked for",
  "compliance.erase_sent_back": "an erase sent back",
};
