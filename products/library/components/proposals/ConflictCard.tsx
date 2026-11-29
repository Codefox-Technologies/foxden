"use client";

import { useState } from "react";
import { PageBody } from "@/components/pages/PageBody";
import type { Decision } from "@/lib/proposals/accept";
import type { ReviewChange } from "@/lib/proposals/read";
import { Field, Textarea } from "@/packages/brand/react/controls";
import styles from "./proposals.module.css";

export type Decide = (decisions: Decision[]) => void;

/**
 * A change whose passage the page has also changed since the suggestion's base (design §6.7: "never
 * applying it blind"): the page's text and the suggestion's side by side, and three decisions, the
 * suggestion, the page's text, or the reviewer's own words, each sent with the hash they were shown.
 */
export function ConflictCard({ change, pending, decide }: { change: ReviewChange; pending: boolean; decide: Decide }) {
  const [editing, setEditing] = useState<string | null>(null);
  const conflict = change.conflict!;
  const at = { number: change.number, hash: change.hash };
  return (
    <section className="lib-stack" aria-label="Conflict with the page">
      <p className="fx-hint">The page has changed this passage since the suggestion was made. Choose which text to keep.</p>
      <div className={styles.sides}>
        <div className={styles.side} data-side="page">
          <h4>On the page now</h4>
          <PageBody markdown={conflict.page} empty="Nothing: the page removed this passage." />
        </div>
        <div className={styles.side} data-side="suggestion">
          <h4>Suggested</h4>
          <PageBody markdown={conflict.suggestion} empty="Nothing: the suggestion removes this passage." />
        </div>
      </div>
      {editing === null ? (
        <div className={styles.actions}>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={pending} onClick={() => decide([{ ...at, decision: "accept", resolution: "suggestion" }])}>
            Take the suggestion
          </button>
          <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={() => decide([{ ...at, decision: "reject", resolution: "page" }])}>
            Keep the page&apos;s
          </button>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={pending} onClick={() => setEditing(conflict.suggestion)}>
            Edit
          </button>
          <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={() => decide([{ ...at, decision: "reject" }])} aria-label={`Turn down change ${change.number}`}>
            Turn down
          </button>
        </div>
      ) : (
        <form
          className="lib-stack"
          onSubmit={(e) => {
            e.preventDefault();
            decide([{ ...at, decision: "accept", resolution: "edit", markdown: editing }]);
          }}
        >
          <Field label="The passage as it should read (markdown)">
            <Textarea value={editing} onChange={(e) => setEditing(e.target.value)} rows={Math.min(12, editing.split("\n").length + 1)} />
          </Field>
          <div className={styles.actions}>
            <button type="submit" className="fx-btn fx-btn-sm fx-btn-primary" disabled={pending}>
              Use this text
            </button>
            <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
