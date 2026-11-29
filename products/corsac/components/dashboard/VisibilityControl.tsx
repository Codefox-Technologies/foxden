"use client";

import { useState, useTransition } from "react";
import {
  VISIBILITY_COPY,
  VISIBILITY_FIELD,
  VISIBILITY_ORDER,
  type Visibility,
} from "@codefox/shared/access";
import { setDocumentVisibilityAction } from "@/app/(dashboard)/documents/actions";
import styles from "@/components/dashboard/dashboard.module.css";
import { attempt } from "@/lib/attempt";
import { SearchSelect } from "@/packages/brand/react/SearchSelect";
import { toast } from "@/packages/brand/react/Toaster";

/**
 * "Who can see this" for one document.
 *
 * Rendered only for the owner — an admin who was shared into a document can
 * read it but cannot widen it, so showing them a control that would only ever
 * refuse is worse than showing none. The server action enforces the same rule;
 * this is the half that makes the refusal unnecessary.
 *
 * Every string is `VISIBILITY_COPY` / `VISIBILITY_FIELD`. The markup is
 * Corsac's — CSS modules, the dashboard's own rail idiom — because the three
 * products have three design languages and sharing JSX would force two of them
 * to change. The *words* are the suite's, which is the half a user notices.
 *
 * Optimistic: the select shows the new level immediately and rolls back on a
 * refusal or a failed request, and says so in a toast. A sharing change that
 * appears to have worked and silently did not is the failure mode worth
 * spending code on.
 */
export default function VisibilityControl({
  documentId,
  value,
  template = false,
}: {
  documentId: string;
  value: Visibility;
  /** A template at `org` is also one an agent's key may draw from (0033), so it says so. */
  template?: boolean;
}) {
  const [level, setLevel] = useState<Visibility>(value);
  const [pending, startTransition] = useTransition();

  function choose(next: Visibility) {
    const previous = level;
    setLevel(next);
    startTransition(async () => {
      const result = await attempt("Could not change who can see this. Put back as it was.", () =>
        setDocumentVisibilityAction(documentId, next),
      );
      if (result.error) setLevel(previous);
      else toast(`Saved. ${VISIBILITY_COPY[next].audience}`, { tone: "success" });
    });
  }

  return (
    <div className={styles.inlineControl}>
      {/* The section title above is `VISIBILITY_FIELD.label`; a visible label
          here would render the same words twice. `aria-label` keeps the select
          named for assistive tech without doubling the ink on screen. */}
      <SearchSelect
        id={`visibility-${documentId}`}
        className="fx-select"
        value={level}
        disabled={pending}
        onChange={(e) => choose(e.target.value as Visibility)}
        aria-label={VISIBILITY_FIELD.label}
        aria-describedby={`visibility-help-${documentId}`}
      >
        {VISIBILITY_ORDER.map((v) => (
          <option key={v} value={v}>
            {VISIBILITY_COPY[v].label}
          </option>
        ))}
      </SearchSelect>
      {/* The chosen level's own sentence, not a static hint: the one thing an
          owner needs to be sure of is who this actually reaches, and for
          `private` that sentence is the promise the code keeps. */}
      <p id={`visibility-help-${documentId}`} className="fx-form-hint">
        {VISIBILITY_COPY[level].audience} {VISIBILITY_FIELD.help}
        {template && level === "org"
          ? " An agent's API key, such as the organization service identity's, can also draw documents from it."
          : null}
      </p>
    </div>
  );
}
