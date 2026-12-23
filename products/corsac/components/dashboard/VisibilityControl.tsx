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
 * Rendered only for the owner; the server action enforces the same rule. The words are `VISIBILITY_COPY` and
 * `VISIBILITY_FIELD`. Optimistic: a refusal or a failed request rolls the level back and says so, because a
 * sharing change must never look done when it was not.
 */
export default function VisibilityControl({
  documentId,
  value,
  template = false,
}: {
  documentId: string;
  value: Visibility;
  /** A template at `org` is also one an agent's key may draw from, so it says so. */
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
      {/* The section title is already `VISIBILITY_FIELD.label`, so the select is named by `aria-label` only. */}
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
      {/* The chosen level's own sentence, so the owner sees who this actually reaches. */}
      <p id={`visibility-help-${documentId}`} className="fx-form-hint">
        {VISIBILITY_COPY[level].audience} {VISIBILITY_FIELD.help}
        {template && level === "org"
          ? " An agent's API key, such as the organization service identity's, can also draw documents from it."
          : null}
      </p>
    </div>
  );
}
