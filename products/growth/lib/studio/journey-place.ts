import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { ancestors, emailSteps, findStep, type EmailStep, type JourneyDefinition, type Step, type Trigger } from "@/lib/journeys/definition";
import { journeyWithVersions, namesFor, workingVersion } from "@/lib/journeys/journeys";
import { conditionWords, matchNames, orList, WEEKDAY_WORDS, type Names } from "@/lib/journeys/words";
import { callOutcomeWords } from "@/lib/outbound/words";
import { matchWords } from "@/lib/scoring/activity/match";
import type { JourneyPlace } from "./prompt";
import { STARTERS } from "@/lib/design/starters";
import { emailLinks, emailText, withoutQuotes } from "./text";
import { JOURNEY_DRAFT_REFUSE } from "./words";

export interface JourneyEmailFacts {
  journeyId: string;
  journeyName: string;
  stepId: string;
  /** The working version's revision, which a Use it carries. */
  revision: number;
  place: JourneyPlace;
  previous: { subject: string; text: string; links: string[] } | null;
  line: string;
}

const plural = (n: number, one: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : `${one}s`}`;
const UNIT = { hours: "hour", days: "day", weeks: "week" } as const;

export function whoWords(t: Trigger, names: Names): string {
  switch (t.kind) {
    case "topic_joined":
      return `joined ${names.topic(t.topic_id)}`;
    case "form_signup":
      return `signed up on ${names.form(t.form_id)}`;
    case "matches":
      return `came to match: ${conditionWords(t.condition, names)}`;
    case "quiet":
      return `have not opened or clicked an email in the last ${t.days} days`;
    case "date":
      return t.date === "added" ? "reached the anniversary of the day they were added" : t.date === "joined_topic" ? "reached the anniversary of the day they joined the journey's topic" : `reached the anniversary of their ${t.attribute_key ?? "date"}`;
    case "deal_stage":
      return `have a deal in Fennec that reached ${t.stage_ids.length ? t.stage_ids.map((id) => names.ref(id)).join(" or ") : "a stage"}`;
    case "activity": {
      const did = matchWords(t.match, matchNames(names));
      return did.charAt(0).toLowerCase() + did.slice(1);
    }
    case "score":
      return `${t.direction === "up" ? "reached" : "fell below"} ${t.threshold_id ? names.ref(t.threshold_id) : "a score threshold"}`;
    case "meeting_booked":
      return "booked a meeting through a booking link";
    case "call_wrapped":
      return t.outcomes.length ? `had a call wrapped up as ${t.outcomes.map(callOutcomeWords).join(" or ")}` : "had a call wrapped up";
    case "release_signed":
      return "signed the release for their words";
  }
}

function waitsBetween(path: readonly Step[], names: Pick<Names, "zone">): string[] {
  const lastEmail = path.map((s) => s.kind).lastIndexOf("email");
  return path.slice(lastEmail + 1).flatMap((s) => {
    if (s.kind !== "wait") return [];
    if (s.for) return [plural(s.for.amount, UNIT[s.for.unit])];
    if (s.until) return [`on ${s.until.days.length === 7 ? "the next day" : s.until.days.join() === "mon,tue,wed,thu,fri" ? "the next weekday" : `the next ${orList(s.until.days.map((d) => WEEKDAY_WORDS[d]))}`} at ${s.until.time} (${names.zone})`];
    return [];
  });
}

export function waitWordsFor(def: Pick<JourneyDefinition, "steps" | "time_zone">, stepId: string): string {
  const path = ancestors(def, stepId);
  const waits = waitsBetween(path, { zone: def.time_zone });
  const before = path.filter((s): s is EmailStep => s.kind === "email").at(-1);
  const after = before ? `email ${emailSteps(def).findIndex((e) => e.id === before.id) + 1}` : "they start";
  if (!waits.length) return before ? `sent right after ${after}` : `the first, sent as they start`;
  const spans = waits.filter((w) => !w.startsWith("on "));
  const days = waits.filter((w) => w.startsWith("on "));
  const head = spans.length ? `sent ${spans.join(" and ")} after ${after}` : `sent after ${after}`;
  return days.length ? `${head}, ${days.join(", then ")}` : head;
}

/** The email before it on its path is read as data (its quotes left out), its links counting as given. */
export async function journeyEmailFacts(dbx: DbOrTx, journeyId: unknown, stepId: unknown): Promise<Refused | JourneyEmailFacts> {
  if (typeof journeyId !== "string" || typeof stepId !== "string" || !journeyId || !stepId) return { error: JOURNEY_DRAFT_REFUSE.notEmail };
  const j = await journeyWithVersions(dbx, journeyId);
  if (!j || j.journey.state === "archived") return { error: JOURNEY_DRAFT_REFUSE.notEmail };
  const version = workingVersion(j);
  const step = version ? findStep(version.definition, stepId) : null;
  if (!version || !step || step.kind !== "email") return { error: JOURNEY_DRAFT_REFUSE.notEmail };
  const def = version.definition;
  const emails = emailSteps(def);
  const n = emails.findIndex((e) => e.id === stepId) + 1;
  const names = await namesFor(dbx, def);
  const before = ancestors(def, stepId)
    .filter((s): s is EmailStep => s.kind === "email")
    .at(-1);
  const previous = before ? (() => {
    const doc = withoutQuotes(before.document);
    return { subject: before.subject, text: emailText(doc), links: emailLinks(doc) };
  })() : null;
  const wait = waitWordsFor(def, stepId);
  const who = whoWords(def.trigger, names);
  return {
    journeyId,
    journeyName: j.journey.name,
    stepId,
    revision: version.revision,
    place: { name: j.journey.name, trigger: who, n, m: emails.length, wait },
    previous,
    line: `Email ${n} of ${emails.length} in ${j.journey.name}, ${wait}, to people who ${who}`,
  };
}

let starterTexts: Set<string> | null = null;
const untouched = (text: string) => (starterTexts ??= new Set(STARTERS.map((s) => emailText(s.document())))).has(text);

/** No block, a starter's email exactly as it came, or nothing but bracketed placeholders. */
export function emptyEmail(doc: EmailStep["document"]): boolean {
  if (!doc.blocks.length) return true;
  const text = emailText(doc);
  return untouched(text) || !/\p{L}/u.test(text.replace(/\[[^\]]*\]/g, ""));
}

export async function emptyJourneyEmails(dbx: DbOrTx, journeyId: string): Promise<Array<{ stepId: string; label: string; line: string }>> {
  const j = await journeyWithVersions(dbx, journeyId);
  const version = j && j.journey.state !== "archived" ? workingVersion(j) : null;
  if (!j || !version) return [];
  const def = version.definition;
  const emails = emailSteps(def);
  const names = await namesFor(dbx, def);
  const who = whoWords(def.trigger, names);
  return emails.flatMap((e, i) => (emptyEmail(e.document) ? [{ stepId: e.id, label: e.label, line: `Email ${i + 1} of ${emails.length}, ${waitWordsFor(def, e.id)}, to people who ${who}` }] : []));
}
