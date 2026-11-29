import { type ComponentProps } from "react";
import { cx } from "./cx";
import type { ControlSize } from "./vocabulary";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";

/** Keeps span content available to assistive technology while hiding it visually. */
export function VisuallyHidden({ className, ...props }: ComponentProps<"span">) {
  return <span className={cx("fx-visually-hidden", className)} {...props} />;
}

/** An animated loading indicator with a status label available to assistive technology. */
export function Spinner({ size = "default", label, words, className, ...props }: ComponentProps<"span"> & {
  /** Indicator size register; defaults to default. */
  size?: ControlSize;
  /** Spoken loading status; defaults to Loading. */
  label?: string;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}) {
  return <span className={cx("fx-spinner-status", className)} role="status" {...props}>
    <span className="fx-kit-spinner" data-size={size} aria-hidden="true" />
    <VisuallyHidden>{label ?? words?.loading ?? FEEDBACK_MESSAGES.loading}</VisuallyHidden>
  </span>;
}
