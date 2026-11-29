import type { ReactNode } from "react";

/**
 * A field's label with the mark of a required field (Corwin
 * `required_fields`). The input carries `required` itself, which is what a
 * screen reader announces and what stops the browser sending it blank.
 */
export function requiredLabel(label: ReactNode, required: boolean): ReactNode {
  if (!required) return label;
  return (
    <>
      {label}
      <span aria-hidden="true" className="text-danger-600">
        {" *"}
      </span>
    </>
  );
}
