import type { ReactNode } from "react";

/**
 * A built-in field's input while it is shown. Once an admin hides the field
 * (Corwin, `hidden_fields`), an edit form carries its stored value
 * through unseen, so saving keeps it; a create form passes no `keep` and sends
 * nothing.
 */
export function HideableField({
  shown,
  name,
  keep,
  children,
}: {
  shown: boolean;
  name: string;
  keep?: string;
  children: ReactNode;
}) {
  if (shown) return children;
  return keep === undefined ? null : <input type="hidden" name={name} value={keep} />;
}
