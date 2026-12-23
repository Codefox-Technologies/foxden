import type { ReactNode } from "react";

/** The input carries `required` itself, which is what a screen reader announces. */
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
