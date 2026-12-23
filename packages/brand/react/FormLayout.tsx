import { useId, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";

/** Import layouts from this module directly when no client boundary is needed. */
export function Fieldset({ legend, hint, className, children, "aria-describedby": describedBy, ...props }: ComponentProps<"fieldset"> & {
  /** Visible and accessible name of the grouped controls. */
  legend: ReactNode;
  /** Supporting text associated with the fieldset. */
  hint?: ReactNode;
}) {
  const id = useId();
  return <fieldset className={cx("fx-fieldset", className)} aria-describedby={[describedBy, hint != null && id].filter(Boolean).join(" ") || undefined} {...props}>
    <legend className="fx-fieldset-legend">{legend}</legend>
    {hint != null && <p className="fx-form-hint" id={id}>{hint}</p>}
    {children}
  </fieldset>;
}

/** Groups related fields beneath a named section heading and optional explanation. */
export function FormSection({ title, description, stacked, children, className, ...props }: Omit<ComponentProps<"section">, "title"> & {
  /** Section heading associated with the section landmark. */
  title: ReactNode;
  /** Supporting explanation displayed beneath the heading. */
  description?: ReactNode;
  /** Keeps the heading above the fields at every width, for a form in a page's column or beside a preview. */
  stacked?: boolean;
}) {
  const id = useId();
  return <section className={cx("fx-form-section", stacked && "fx-form-section-stacked", className)} aria-labelledby={id} {...props}>
    <header className="fx-form-section-head">
      <h2 id={id} className="fx-form-section-title">{title}</h2>
      {description != null && <p className="fx-form-section-description">{description}</p>}
    </header>
    <div className="fx-form-section-fields">{children}</div>
  </section>;
}

/** Put the primary action last in DOM order, after secondary actions. */
export function FormActions({ sticky, className, ...props }: ComponentProps<"div"> & {
  /** Keeps the form action row visible using the sticky layout treatment. */
  sticky?: boolean;
}) {
  return <div className={cx("fx-form-actions", sticky && "fx-form-actions-sticky", className)} {...props} />;
}


/** Aligns labels, hints, controls and errors across a row of fields. */
export function FormGrid({ columns = 2, className, children, ...props }: ComponentProps<"div"> & {
  /** Preferred columns on a wide form; narrow containers stack the fields. */
  columns?: 2 | 3;
}) {
  return <div {...props} className={cx("fx-form-grid-frame", className)}><div className="fx-form-grid" data-columns={columns}>{children}</div></div>;
}
