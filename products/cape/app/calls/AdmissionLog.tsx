"use client";
import { useSyncExternalStore } from "react";
import { Card, Chip } from "@/packages/brand/react/controls";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { RULE_WORDS } from "@/lib/outbound/rule-words";
import type { AdmissionLogEntry } from "./types";
import styles from "./Calls.module.css";

const STEPS: Record<AdmissionLogEntry["step"], string> = { dial: "When the number was dialled", join: "When the agent’s phone joined", fence: "Just before it rang out" };
const KINDS: Record<string, string> = { reply: "calling someone back", service: "a call to an existing customer", sales: "a sales call", "consent-request": "a call to ask for consent" };

const never = () => () => {};
const readerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function windowWords(w: NonNullable<AdmissionLogEntry["window"]>): string {
  const hours = w.profile ? "South African sales hours" : "your opening hours";
  const at = w.localTime ? ` (${w.localTime.slice(0, 5)} where they are)` : "";
  if (w.open) return `It was inside ${hours}${at}.`;
  const why = w.basis === "holiday" || w.basis === "holiday-observed" ? `, on ${w.detail ?? "a public holiday"}`
    : w.basis === "last-minutes" ? ", in the last five minutes" : w.basis === "declared-closed" ? `, on ${w.detail ?? "a closed day"}` : "";
  return `It was outside ${hours}${at}${why}.`;
}
function basisWords(basis: Record<string, unknown> | null): string | null {
  switch (basis?.kind) {
    case "inbound-contact": return "They had called us recently.";
    case "consent": return "They agreed to sales calls.";
    case "existing-customer": return "They are an existing customer.";
    case "own-b2b-sales": return "It was a business sales call, which needs no consent.";
    case "requested-time": return "They asked to be called at this time.";
    default: return null;
  }
}

export default function AdmissionLog({ entries, placed }: { entries: AdmissionLogEntry[]; placed: boolean }) {
  // The reader's own clock, to the second: the server paints UTC and the browser repaints once hydrated.
  const zone = useSyncExternalStore(never, readerZone, () => "UTC");
  if (!entries.length) return null;
  const blocked = entries.some(e => e.verdict === "refused");
  const title = blocked && !placed ? "Why this call was not placed" : blocked ? "Why this call was stopped" : "Why this call was allowed";
  return <Card role="region" aria-label={title}>
    <Accordion flush items={[{ value: "why", title, meta: `${entries.length} ${entries.length === 1 ? "check" : "checks"}`, content: <Timeline variant="audit" timeZone={zone} className={styles.checks}>
      {entries.map(e => {
        const refused = e.verdict === "refused";
        const sentences = [`Checked as ${KINDS[e.purpose] ?? "a call"}.`, e.window ? windowWords(e.window) : null, basisWords(e.basis),
          e.testOnlySelfDial ? "It was a test call to one of our own numbers." : null].filter(Boolean).join(" ");
        return <TimelineEvent key={e.id} at={e.at} tone={refused ? "danger" : "success"} data-verdict={e.verdict}
          title={<><strong>{STEPS[e.step]}</strong>{" "}<Chip size="sm" tone={refused ? "danger" : "success"}>{refused ? "Blocked" : "Allowed"}</Chip></>}>
          <p>{sentences}</p>
          {refused && <ul>{e.reasons.map(r => <li key={r}>{RULE_WORDS[r] ?? "It wasn’t allowed."}</li>)}</ul>}
        </TimelineEvent>;
      })}
    </Timeline> }]} />
  </Card>;
}
