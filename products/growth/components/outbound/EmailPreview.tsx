"use client";

import "./outbound.css";
import { MergeText } from "./MergeText";
import { fillFields, type MergeValues } from "@/lib/outbound/merge";
import { FOOT_WORDS } from "@/lib/outbound/words";

export interface PreviewPerson {
  values: MergeValues;
  to: string;
  from: string;
  signature: string;
  /** Where the stop link would go, with a sample token. */
  stopUrl: string;
}

/**
 * `foot`: the lines a person's release froze, the stop line last; else the default rule's foot. Plain
 * text, as it goes.
 */
export function EmailPreview({ subject, body, person, foot, caption }: { subject: string | null; body: string; person: PreviewPerson; foot?: readonly string[]; caption?: string }) {
  const filled = fillFields(body, person.values);
  const head = subject === null ? null : fillFields(subject, person.values);
  const missing = [...new Set([...filled.missing, ...(head?.missing ?? [])])];
  const text = [filled.text.trim(), person.signature.trim(), ...(foot ?? [FOOT_WORDS.stopLine(person.stopUrl)])].filter(Boolean).join("\n\n");
  return (
    <figure className="growth-outreach-preview" aria-label="As a person gets it">
      <figcaption className="growth-muted">{caption ?? `As ${person.to} gets it`}</figcaption>
      <dl className="growth-outreach-preview-head">
        <dt>From</dt>
        <dd>{person.from}</dd>
        <dt>Subject</dt>
        <dd>{head ? head.text || <span className="growth-muted">No subject yet</span> : <span className="growth-muted">Re: their first email&apos;s subject</span>}</dd>
      </dl>
      <pre className="growth-outreach-preview-body">{text}</pre>
      {missing.length ? (
        <p className="growth-outreach-missing">
          Not filled for this person: <MergeText text={missing.map((f) => `{{${f}}}`).join(" ")} tone="warning" />
        </p>
      ) : null}
    </figure>
  );
}
