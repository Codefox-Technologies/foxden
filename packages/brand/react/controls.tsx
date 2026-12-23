import {
  cloneElement,
  Fragment,
  isValidElement,
  useId,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { cx } from "./cx";
import { SearchSelect, type SearchSelectProps } from "./SearchSelect";
import { CardHeader, CardFooter } from "./Card";
import type { ControlSize, StatusTone } from "./vocabulary";
export { CardHeader, CardBody, CardFooter, CardSep, SubHead } from "./Card";

/**
 * The suite's form controls and surfaces, as React over `css/ui.css`. No
 * "use client": `useId` is in React's server build, so this renders either side.
 * `buttonClass()` puts a button's look on a Link, `<summary>` or `<label>`; the
 * ⌘↩ badge is `<SubmitChordHint className="fx-kbd" />` as a child.
 * `<Button asChild>` does the same with the button's slots and busy state.
 */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "dashed";

const VARIANT: Record<ButtonVariant, string | undefined> = {
  primary: "fx-btn-primary",
  secondary: undefined,
  ghost: "fx-btn-ghost",
  danger: "fx-btn-danger",
  dashed: "fx-btn-dashed",
};

const SIZE: Record<ControlSize, string | undefined> = {
  default: undefined,
  sm: "fx-btn-sm",
  xs: "fx-btn-xs",
  touch: "fx-btn-touch",
};

export interface ButtonLook {
  /** `primary` is the one filled action on a surface; `dashed` stands in for something not there yet, such as "I sign too" under a list of signers. */
  variant?: ButtonVariant;
  /** Button size register; defaults to default. */
  size?: ControlSize;
  /** Fills its container's width, such as the one action at the foot of a narrow panel. The look comes with the kit. */
  block?: boolean;
  /** Additional classes joined with the button's variant and size classes. */
  className?: string;
}

/** Returns shared button classes for a variant and size, including non-button elements. */
export function buttonClass({ variant = "secondary", size = "default", block, className }: ButtonLook = {}): string {
  return cx("fx-btn", VARIANT[variant], SIZE[size], block && "fx-btn-block", className);
}

export interface ButtonProps extends ComponentProps<"button">, ButtonLook {
  /** Spinner, and every press refused until it ends, so a second click cannot fire the request twice. It says `aria-disabled`, not `disabled`: a browser takes the focus off a disabled button and drops it on the page. */
  loading?: boolean;
  /** Replacement content shown while loading; otherwise keeps the existing children. */
  loadingLabel?: ReactNode;
  /** Content before the label, usually an icon; the spinner takes its place while loading, so the width holds. */
  leading?: ReactNode;
  /** Content after the label, such as an arrow or a key cap. */
  trailing?: ReactNode;
  /** Puts the button's classes, slots and busy state on its one child element, such as a router link, instead of rendering a button; disabled and loading become aria-disabled and aria-busy. */
  asChild?: boolean;
}

/** A busy button's press: no submit, no handler, nobody above it told. */
const refuse = (event: { preventDefault(): void; stopPropagation(): void }) => {
  event.preventDefault();
  event.stopPropagation();
};

/** A shared native button with variant sizing, optional icon slots and a loading state that refuses a second press and keeps the focus. */
export function Button({
  variant,
  size,
  block,
  className,
  loading,
  loadingLabel,
  leading,
  trailing,
  asChild,
  disabled,
  children,
  ...props
}: ButtonProps) {
  const spinner = loading && <span className="fx-spinner" aria-hidden="true" />;
  if (asChild && isValidElement<SlotProps>(children)) {
    const own = children.props.children;
    return withSlot(children, {
      ...props,
      className: buttonClass({ variant, size, block, className }),
      "aria-disabled": disabled || loading || undefined,
      "aria-busy": loading || undefined,
    }, <>{spinner || leading}{loading && loadingLabel ? loadingLabel : own}{trailing}</>);
  }
  return (
    <button
      className={buttonClass({ variant, size, block, className })}
      disabled={disabled && !loading}
      aria-busy={loading || undefined}
      {...props}
      {...(loading ? { "aria-disabled": true, onClick: refuse } : undefined)}
    >
      {spinner || leading}
      {loading && loadingLabel ? loadingLabel : children}
      {trailing}
    </button>
  );
}

type SlotProps = Record<string, unknown> & { className?: string; children?: ReactNode };

/**
 * `asChild` without slot.ts, which imports client hooks this server-renderable
 * module must not reach: the child's own props win, classes join, and where
 * both give a handler, theirs runs first and then ours.
 */
function withSlot(child: ReactElement<SlotProps>, ours: SlotProps, content: ReactNode): ReactElement {
  const theirs = child.props;
  const merged: SlotProps = { ...ours, ...theirs, className: cx(ours.className, theirs.className) };
  for (const key of Object.keys(ours)) {
    const [a, b] = [theirs[key], ours[key]];
    if (/^on[A-Z]/.test(key) && typeof a === "function" && typeof b === "function") {
      merged[key] = (event: unknown) => {
        (a as (e: unknown) => void)(event);
        (b as (e: unknown) => void)(event);
      };
    }
  }
  return cloneElement(child, merged, content);
}

/** `aria-label` is required by the type: an icon is not a name. */
export function IconButton({
  variant = "ghost",
  className,
  ...props
}: Omit<ButtonProps, "size" | "loadingLabel" | "leading" | "trailing" | "block"> & {
  /** Required accessible action name for the icon-only button. */
  "aria-label": string;
}) {
  return <Button variant={variant} className={cx("fx-btn-icon", className)} {...props} />;
}

/**
 * A native input wearing the suite's shared field class; `className` lands on the input.
 * @deprecated Use `Input` from inputs.tsx, which reads its Field's label, hint and error and puts `className` on its frame (`inputClassName` reaches the input).
 */
export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cx("fx-input", className)} {...props} />;
}

/**
 * Three rows unless told otherwise: the UA default of two reads as a single-line field.
 * @deprecated Use `Textarea` from inputs.tsx, which reads its Field's label, hint and error and puts `className` on its frame (`textareaClassName` reaches the textarea).
 */
export function Textarea({ className, rows = 3, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cx("fx-textarea", className)} rows={rows} {...props} />;
}

/**
 * A native select underneath, so it posts with a plain form and renders with
 * no script; hydrated on a pointer device it opens a fuzzy-searchable list
 * (`SearchSelect.tsx`). `search={false}` keeps the list without the box.
 */
export function Select({ className, ...props }: SearchSelectProps) {
  return <SearchSelect className={cx("fx-select", className)} {...props} />;
}

/** A native label wearing the suite's shared label class. */
export function Label({ className, ...props }: ComponentProps<"label">) {
  return <label className={cx("fx-label", className)} {...props} />;
}

/** Announces a field error when content is present. */
export function FieldError({ id, className, children }: {
  /** DOM ID referenced by the field control's aria-describedby. */
  id?: string;
  /** Additional classes on the error paragraph. */
  className?: string;
  /** Error content; no paragraph is rendered when this is empty. */
  children?: ReactNode;
}) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className={cx("fx-error", className)}>
      {children}
    </p>
  );
}

type ControlProps = { id?: string; "aria-describedby"?: string; "aria-invalid"?: unknown };

/**
 * A single element child is cloned with the id and `aria-describedby` points at
 * hint and error, so they are read as description, not folded into the name.
 * Any other child falls back to a wrapping `<label>`: weaker, never unlabelled.
 * @deprecated Use `Field` from Form.tsx, whose context every library control reads (Input, Combobox, TagInput, Mentions, the choices and dates).
 */
export function Field({
  label,
  hint,
  error,
  className,
  children,
}: {
  /** Visible label associated with the child control. */
  label: ReactNode;
  /** Supporting description linked to the child control through aria-describedby. */
  hint?: ReactNode;
  /** Validation error announced and linked to the control, which is marked invalid. */
  error?: ReactNode;
  /** Additional classes on the field wrapper. */
  className?: string;
  /** Control to label; one element receives the generated ID and accessibility attributes. */
  children: ReactNode;
}) {
  const auto = useId();
  const control =
    isValidElement<ControlProps>(children) && children.type !== Fragment
      ? (children as ReactElement<ControlProps>)
      : null;
  const id = control?.props.id ?? auto;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const tail = (
    <>
      {hint && (
        <p id={hintId} className="fx-hint">
          {hint}
        </p>
      )}
      <FieldError id={errorId}>{error}</FieldError>
    </>
  );

  if (!control)
    return (
      <label className={cx("fx-field", className)}>
        <span className="fx-label">{label}</span>
        {children}
        {tail}
      </label>
    );

  const describedBy = [control.props["aria-describedby"], errorId, hintId].filter(Boolean).join(" ");
  return (
    <div className={cx("fx-field", className)}>
      <label className="fx-label" htmlFor={id}>
        {label}
      </label>
      {cloneElement(control, {
        id,
        "aria-invalid": error ? true : control.props["aria-invalid"],
        "aria-describedby": describedBy || undefined,
      })}
      {tail}
    </div>
  );
}

/** A shared card surface with optional heading, actions and footer content. */
export function Card({
  title,
  subtitle,
  actions,
  count,
  aside,
  footer,
  ruled,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  /** Optional heading content displayed in the card header. */
  title?: ReactNode;
  /** Supporting text displayed below the card heading. */
  subtitle?: ReactNode;
  /** Actions displayed at the end of the card header. */
  actions?: ReactNode;
  /** Optional count passed to the shared CardHeader. */
  count?: ReactNode;
  /** Optional aside content passed to the shared CardHeader. */
  aside?: ReactNode;
  /** Content placed below the card body inside CardFooter. */
  footer?: ReactNode;
  /** Requests the shared CardHeader and controls its bottom dividing rule. */
  ruled?: boolean;
}) {
  return (
    <div className={cx("fx-card", className)} {...props}>
      {count !== undefined || aside !== undefined || ruled !== undefined ? (
        <CardHeader title={title} subtitle={subtitle} count={count} aside={aside} actions={actions} ruled={ruled} />
      ) : (title || actions) && (
        <header className="fx-card-head">
          <div>
            {title && <h2 className="fx-card-title">{title}</h2>}
            {subtitle && <p className="fx-card-sub">{subtitle}</p>}
          </div>
          {actions}
        </header>
      )}
      {children}
      {footer != null && <CardFooter>{footer}</CardFooter>}
    </div>
  );
}

/** Named for meaning: quiet = not started, info = live or worth knowing, warning = look before it is danger. */
export type ChipTone = "neutral" | "quiet" | "accent" | StatusTone;

// The stylesheet's class words, which kept the old spellings.
const CHIP_CLASS: Partial<Record<ChipTone, string>> = { success: "good", warning: "warn" };

/** A status word, never a control. */
export function Chip({ tone = "neutral", size = "default", icon, children, className, ...props }: ComponentProps<"span"> & {
  /** Semantic status tone; defaults to neutral. */
  tone?: ChipTone;
  /** Chip size register; defaults to default. */
  size?: "default" | "sm";
  /** Decorative status icon before the chip's text. */
  icon?: ReactNode;
}) {
  return (
    <span className={cx("fx-chip", tone !== "neutral" && `fx-chip-${CHIP_CLASS[tone] ?? tone}`, size === "sm" && "fx-chip-sm", className)} {...props}>
      {icon != null && <span className="fx-chip-icon" aria-hidden="true">{icon}</span>}
      {children}
    </span>
  );
}
