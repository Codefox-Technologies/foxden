import type { SequenceStepKind } from "../definition";
import { RULE_WORDS } from "../words";
import type { MustCarry, RegionRule, RuleKind } from "./schema";

/**
 * `wait` is a later step after an ask nobody answered yet. Every electronic step is decided again under the current
 * rule just before it goes. Pure.
 */

/** Strongest first. */
export type Basis = "consented" | "customer" | "enquired" | "cold";
export type AddressKind = "named" | "role" | "personal";
export type Subscriber = "corporate" | "individual" | "unknown";

/** After it the enrolment ends and the person is never asked again. */
export const ASK_WAIT_DAYS = 30;

export interface DecidePerson {
  name: string;
  /** Their company's name, for a sentence that names it ("Harbex Parcel"); null when not known. */
  company?: string | null;
  /** `*` when not known. */
  region: string;
  addressKind: AddressKind;
  /** Null: not known. */
  soleTrader: boolean | null;
  subscriber: Subscriber;
  basis: Basis;
  enquiredAt?: Date | null;
  /** A `role_relevant` message goes only when one matches their title. */
  title?: string | null;
  fitRoles?: readonly string[] | null;
  /** Read by `published_relevant`. */
  publishedUrl?: string | null;
  /**
   * `closed` once they said no, or never answered in 30 days: then they are never asked again. Null or absent: never
   * asked.
   */
  ask?: { sentAt: Date; closed: null } | { sentAt: Date | null; closed: "refused" | "no_answer" } | null;
}

export interface DecideStep {
  kind: SequenceStepKind;
  at: Date;
}

export type Decision =
  | { answer: "allowed"; carry: MustCarry; tracking: RegionRule["tracking"] }
  | { answer: "ask_once"; carry: MustCarry; tracking: RegionRule["tracking"] }
  | { answer: "wait"; words: string }
  | { answer: "refused"; words: string };

/** A call is Cape's to decide; a task is the member's own. */
const ELECTRONIC: ReadonlySet<SequenceStepKind> = new Set(["email", "linkedin", "whatsapp"]);

const allowed = (rule: RegionRule): Decision => ({ answer: "allowed", carry: rule.must_carry, tracking: rule.tracking });

type IndividualWhy = "personal" | "sole_trader" | "individual" | "unknown";

function individualWhy(person: DecidePerson, rule: RegionRule): IndividualWhy | null {
  if (person.addressKind === "personal") return "personal";
  if (person.soleTrader === true) return "sole_trader";
  if (person.subscriber === "individual") return "individual";
  if (person.subscriber === "unknown" && rule.electronic.unknown_subscriber === "as_individual") return "unknown";
  return null;
}

export function coldKind(person: DecidePerson, rule: RegionRule): RuleKind {
  const e = rule.electronic;
  if (individualWhy(person, rule)) return e.cold_individual;
  return person.addressKind === "role" ? e.cold_role : e.cold_named;
}

const monthsAfter = (d: Date, months: number): Date => {
  const out = new Date(d);
  out.setUTCMonth(out.getUTCMonth() + months);
  return out;
};

const fold = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function titleMatches(title: string | null | undefined, roles: readonly string[] | null | undefined): boolean {
  if (!title || !roles || roles.length === 0) return false;
  const said = ` ${fold(title)} `;
  return roles.some((role) => {
    const r = fold(role);
    return r.length > 0 && said.includes(` ${r} `);
  });
}

function refusedCold(person: DecidePerson, rule: RegionRule): Decision {
  const region = rule.region;
  switch (individualWhy(person, rule)) {
    case "personal":
      return { answer: "refused", words: RULE_WORDS.personalAddress(region) };
    case "sole_trader":
      return { answer: "refused", words: RULE_WORDS.soleTrader(region) };
    case "individual":
      return { answer: "refused", words: RULE_WORDS.individual(region, person.name) };
    case "unknown":
      return { answer: "refused", words: RULE_WORDS.notACompany(region, person.company ?? null, person.name) };
    default:
      return { answer: "refused", words: RULE_WORDS.noCold(region, person.name) };
  }
}

function underKind(kind: RuleKind, person: DecidePerson, step: DecideStep, rule: RegionRule): Decision {
  switch (kind) {
    case "opt_out":
      return allowed(rule);
    case "role_relevant":
      return titleMatches(person.title, person.fitRoles) ? allowed(rule) : { answer: "refused", words: RULE_WORDS.notAboutTheirJob(rule.region, person.name) };
    case "published_relevant":
      return person.publishedUrl ? allowed(rule) : { answer: "refused", words: RULE_WORDS.needsPublished(rule.region, person.name) };
    case "ask_once": {
      const ask = person.ask ?? null;
      if (!ask) return { answer: "ask_once", carry: rule.must_carry, tracking: rule.tracking };
      if (ask.closed === "refused") return { answer: "refused", words: RULE_WORDS.saidNoToAsk(rule.region, person.name) };
      if (ask.closed === "no_answer") return { answer: "refused", words: RULE_WORDS.noAnswerToAsk(rule.region, person.name) };
      if (ask.sentAt && step.at.getTime() - ask.sentAt.getTime() >= ASK_WAIT_DAYS * 86_400_000) return { answer: "refused", words: RULE_WORDS.noAnswerToAsk(rule.region, person.name) };
      return { answer: "wait", words: RULE_WORDS.askWaiting(rule.region, person.name) };
    }
    case "consent":
    case "never":
      return refusedCold(person, rule);
  }
}

export function decide(person: DecidePerson, step: DecideStep, rule: RegionRule): Decision {
  if (!ELECTRONIC.has(step.kind)) return allowed(rule);
  if (person.basis === "consented") return allowed(rule);
  if (person.basis === "customer") {
    return rule.electronic.customer === "allowed" ? allowed(rule) : { answer: "refused", words: RULE_WORDS.noCustomers(rule.region, person.name) };
  }
  if (person.basis === "enquired") {
    const months = rule.electronic.enquired_months;
    const still = months === null || (person.enquiredAt != null && step.at < monthsAfter(person.enquiredAt, months));
    if (still) return allowed(rule);
  }
  return underKind(coldKind(person, rule), person, step, rule);
}
