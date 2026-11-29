import type { ReactNode } from "react";
import { cx } from "./cx";
import { machineLineClass } from "./den-v9";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";

/**
 * The machine line (den canon v9, 7.6): the one voice for anything a
 * machine produced, with no colour of its own. One Fragment Mono sentence:
 * who wrote it, then what and when ("Machine generated · Arctic, from the 26
 * transcript turns · yesterday 11:33"). `compact` is who and when on one
 * line, with the sentence moved to where it acts (the product's own link
 * beside it).
 *
 * No dotted rule: the owner ruled the dots out ("without
 * dots is much better").
 *
 * Over `css/kit/instruments.css`; hook-free, so a server component renders it.
 */

const svg = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

/** A small robot: the default mark for "a machine wrote this". */
export const MachineIcon = () => (
  <svg {...svg}>
    <rect x="4" y="8" width="16" height="12" rx="2" />
    <path d="M12 8V4M8 4h8M9 13h.01M15 13h.01M10 17h4" />
  </svg>
);

/** Machine attribution with optional source content and a semantic timestamp, in the shared mono register. */
export function MachineLine({
  by,
  icon = <MachineIcon />,
  children,
  when,
  dateTime,
  compact = false,
  words,
  className,
}: {
  /** Who wrote it: "Machine generated", "Machine flagged", "Culpeo agent". */
  by?: ReactNode;
  /** Mark before the attribution; defaults to the machine icon. */
  icon?: ReactNode;
  /** What it produced, from what. Left out of a compact line, which says it where it acts. */
  children?: ReactNode;
  /** When, as words ("yesterday 11:33", "10:19"). */
  when?: ReactNode;
  /** The machine-readable time for `when`. */
  dateTime?: string;
  /** Uses an inline span and compact styling instead of a paragraph; defaults to false. */
  compact?: boolean;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
  /** Additional classes on the attribution line. */
  className?: string;
}) {
  const time = when != null ? <time dateTime={dateTime}>{when}</time> : null;
  const Tag = compact ? "span" : "p";
  return (
    <Tag className={cx(machineLineClass({ compact }), className)}>
      <span className="fx-machine-by">
        {icon}
        {by === undefined ? words?.machineGenerated ?? FEEDBACK_MESSAGES.machineGenerated : by}
      </span>
      {children}
      {children != null && time != null && " · "}
      {time}
    </Tag>
  );
}
