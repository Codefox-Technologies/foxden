import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card, Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { PURPOSE_WORDS, RULE_NAMES, RULE_WORDS } from "@/lib/outbound/rule-words";
import type { AdmissionLogEntry } from "./types";

const STEPS: Record<AdmissionLogEntry["step"], string> = { dial: "When dialled", join: "When the agent’s line joined", fence: "Just before dialling" };

/** Where the call was allowed to be made, in words: the window it was inside and the basis it was made on. */
function windowWords(w: NonNullable<AdmissionLogEntry["window"]>): string {
  const where = w.profile ? "SA sales hours" : "Line hours";
  const time = w.localTime ? ` at ${w.localTime.slice(0, 5)}` : "";
  if (w.open) return `${where}: open${time}`;
  const why = w.basis === "holiday" || w.basis === "holiday-observed" ? (w.detail ? ` (${w.detail})` : " (public holiday)")
    : w.basis === "last-minutes" ? " (last 5 minutes)" : w.basis === "declared-closed" ? (w.detail ? ` (${w.detail})` : " (closed day)") : "";
  return `${where}: closed${time}${why}`;
}
function basisWords(basis: Record<string, unknown> | null): string | null {
  if (!basis) return null;
  switch (basis.kind) {
    case "inbound-contact": return "Returning their call";
    case "consent": return "They agreed to sales calls (consent recorded)";
    case "existing-customer": return "Existing customer, cleared by the registry";
    case "own-b2b-sales": return "Codefox’s own B2B sales setting (no consent needed)";
    case "requested-time": return "At the time they asked for";
    default: return null;
  }
}
/** Stage 3c review I1: what the client already had with the number, which a reply or a service call is made on. */
function relationshipWords(relationship: Record<string, unknown> | null | undefined, basis: Record<string, unknown> | null): string | null {
  if (!relationship || relationship.kind === basis?.kind) return null;
  if (relationship.kind === "inbound-contact") return "They called us recently";
  if (relationship.kind === "existing-customer") return "Known customer";
  return null;
}

/**
 * Plan 03 P3: the lawful-call admission's log on Call detail, for leads and admins. Every evaluation of an outbound
 * call — when it was dialled, when the agent's line joined, and just before the number was dialled — with what it was
 * checked as, the window it fell in, the basis, and every rule that refused it, in the same words the agent read.
 */
export default function AdmissionLog({ entries }: { entries: AdmissionLogEntry[] }) {
  if (!entries.length) return null;
  return <Card role="region" aria-label="Calling rules">
    <CardHeader title="Calling rules" subtitle={`${entries.length} ${entries.length === 1 ? "check" : "checks"} · each one is kept`} ruled />
    <CardBody><Timeline timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone} timeFormat="time">{entries.map(e => {
      const refused = e.verdict === "refused";
      const facts = [PURPOSE_WORDS[e.purpose] ?? e.purpose, e.window ? windowWords(e.window) : null, basisWords(e.basis), relationshipWords(e.relationship, e.basis), e.testOnlySelfDial ? "Test number (harness)" : null]
        .filter(Boolean).join(" · ");
      return <TimelineEvent key={e.id} at={e.at} data-verdict={e.verdict} tone={refused ? "danger" : "success"} icon={<Icon name={refused ? "shield-alert" : "shield-check"} size={14} />}
        title={<><strong>{STEPS[e.step]}</strong> <Chip size="sm" tone={refused ? "danger" : "success"}>{refused ? "Refused" : "Allowed"}</Chip></>}>
        <p>{facts}</p>
        {refused && <ul>{e.reasons.map(r => <li key={r}><b>{RULE_NAMES[r] ?? "Rule"}</b> {RULE_WORDS[r] ?? "It wasn’t allowed."}</li>)}</ul>}
      </TimelineEvent>;
    })}</Timeline></CardBody>
  </Card>;
}
