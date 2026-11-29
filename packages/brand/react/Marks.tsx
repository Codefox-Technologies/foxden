import type { ComponentProps, ReactNode } from "react";
import { formatDuration, initialsOf } from "../../shared/src/format/index";
import { cx } from "./cx";
import { Icon } from "./icons";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";
import { Avatar } from "./Avatar";
import { hueFor, type PersonHue } from "./person-hues";
import { ageState, meetsThreshold, tagHueFor, type AgeInstant, type AgeThresholds, type TagHue, type UrgencyTone } from "./urgency";
export { TAG_HUES, type TagHue } from "./urgency";

/** Categories, identity and time signals over css/kit/marks.css. These marks
 * are server-renderable. Pair a decorative dot or tile with a visible name;
 * pass aria-label when it stands alone. Urgency always names the action due.
 */
type SpanProps = ComponentProps<"span">;
export type DotTone = "neutral" | "attention" | "urgent" | "success" | "info";
export type DotProps = SpanProps & {
  /** Marker size register; defaults to default. */
  size?: "sm" | "default";
  /** Uses a square marker; defaults to true for a category hue and false otherwise. */
  square?: boolean;
  /** Draws the marker as a ring in its tone rather than a filled dot: a thing that did not happen (a missed call, a call nobody answered) beside the filled one that did. */
  hollow?: boolean
} & (
  | {
    /** Category hue, mutually exclusive with tone. */
    hue?: TagHue;
    /** Semantic marker tone, mutually exclusive with hue; defaults to neutral without a hue. */
    tone?: never
  }
  | {
    /** Semantic marker tone, mutually exclusive with hue; defaults to neutral without a hue. */
    tone?: DotTone;
    /** Category hue, mutually exclusive with tone. */
    hue?: never
  }
);

/** A category or status marker, decorative beside children and named by aria-label when standalone. */
export function Dot({ hue, tone, size = "default", square = hue !== undefined, hollow, className, children, ...props }: DotProps) {
  if (children != null) return <span className={cx("fx-dot-label", className)} {...props}>
    <span className="fx-dot" aria-hidden="true" data-hue={hue} data-tone={hue ? undefined : tone ?? "neutral"} data-size={size} data-square={square || undefined} data-hollow={hollow || undefined} />
    {children}
  </span>;
  return <span aria-hidden={props["aria-label"] ? undefined : true} role={props["aria-label"] ? "img" : undefined}
    className={cx("fx-dot", className)} data-hue={hue} data-tone={hue ? undefined : tone ?? "neutral"}
    data-size={size} data-square={square || undefined} data-hollow={hollow || undefined} {...props} />;
}

export interface TagProps extends SpanProps {
  /** Category hue; defaults to grey. */
  hue?: TagHue;
  /** Tag size register; defaults to default. */
  size?: "sm" | "default";
  /** Background treatment; defaults to soft. */
  variant?: "soft" | "plain";
  /** Optional decorative glyph for the category (a building for External). It takes the category square's place,
   * drawn in the hue, since two marks side by side would say one thing twice. */
  icon?: ReactNode;
  /** Wears a person's hue instead of a category's, for what belongs to one person (a signer's fields): their soft
   * and ink, and no category square, since the square says category. Pass the hue the person wears on this surface. */
  person?: PersonHue;
}
/** A category label led by a square hue marker, or by the category's own glyph in that hue. */
export function Tag({ hue = "grey", size = "default", variant = "soft", icon, person, children, className, ...props }: TagProps) {
  return <span className={cx("fx-tag", className)} data-hue={person ? undefined : hue} data-person={person} data-size={size} data-variant={variant} {...props}>
    {!person && icon == null && <Dot hue={hue} size="sm" square />}
    {icon != null && <span className="fx-mark-icon" aria-hidden="true">{icon}</span>}
    <span className="fx-tag-label">{children}</span>
  </span>;
}

export type UrgencyProps = SpanProps & {
  /** Whether the due action needs attention or immediate action. */
  tone: UrgencyTone;
  /** Decorative replacement for the default clock or alert mark. */
  icon?: ReactNode
} & (
  | {
    /** Inclusive boundary in the same units as value; omit both when the caller already determined urgency. */
    threshold: number;
    /** Measured quantity tested against threshold; omit both when urgency is already determined. */
    value: number
  }
  | {
    /** Inclusive boundary in the same units as value; omit both when the caller already determined urgency. */
    threshold?: never;
    /** Measured quantity tested against threshold; omit both when urgency is already determined. */
    value?: never
  }
);
/** Omit threshold/value only when the caller has already decided this is due. */
export function Urgency({ tone, icon, threshold, value, children, className, ...props }: UrgencyProps) {
  if (threshold !== undefined && !meetsThreshold(value!, threshold)) return null;
  return <span className={cx("fx-urgency", className)} data-tone={tone} {...props}>
    <span className="fx-mark-icon" aria-hidden="true">{icon ?? <Icon name={tone === "urgent" ? "alert" : "clock"} />}</span>
    {children}
  </span>;
}

export interface AgeProps extends Omit<ComponentProps<"time">, "children" | "dateTime"> {
  /** Event instant as a Date, parseable string or epoch milliseconds. */
  since: AgeInstant;
  /** Caller-supplied current instant in the same accepted formats, keeping server and client output aligned. */
  now: AgeInstant;
  /** Milliseconds since the event. Equality crosses the threshold. */
  thresholds: AgeThresholds;
  /** The feedback family's words for days and the spoken age, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}
/** Elapsed time from a supplied clock with inclusive attention and urgency thresholds. */
export function Age({ since, now, thresholds, words, className, ...props }: AgeProps) {
  const state = ageState(since, now, thresholds);
  if (!state) return null;
  const m = { ...FEEDBACK_MESSAGES, ...words };
  const days = Math.floor(state.elapsed / 86_400_000);
  const text = days ? m.ageDays(days) : formatDuration(Math.floor(state.elapsed / 60_000) * 60, { minutes: true });
  return <time className={cx("fx-age", className)} dateTime={new Date(since).toISOString()} data-tone={state.tone}
    aria-label={m.ageLabel(text, state.tone)} {...props}>
    {state.tone && <span className="fx-mark-icon" aria-hidden="true"><Icon name={state.tone === "urgent" ? "alert" : "clock"} /></span>}
    {text}
  </time>;
}

/** Inline threshold text in the shared threshold register. */
export function Threshold({ children, className, ...props }: SpanProps) {
  return <span className={cx("fx-threshold", className)} {...props}><span>{children}</span></span>;
}

export type LogoTileProps = SpanProps & {
  /** Name used for initials and a deterministic fallback hue; defaults to an empty string. */
  name?: string;
  /** Artwork replacing the name's initials. */
  icon?: ReactNode;
  /** Tile size register; defaults to md. */
  size?: "sm" | "md" | "lg"
} & (
  | {
    /** Identity kind selecting person or category hues; defaults to company. */
    kind?: "company";
    /** Stored person hue for a company or category hue for a form; otherwise derived from name. */
    hue?: PersonHue
  }
  | {
    /** Identity kind selecting person or category hues; defaults to company. */
    kind: "form";
    /** Stored person hue for a company or category hue for a form; otherwise derived from name. */
    hue?: TagHue
  }
);
/** A company uses person hues; a form uses category hues. Store a hue to keep it through a rename. */
export function LogoTile({ name = "", icon, size = "md", kind = "company", hue, className, ...props }: LogoTileProps) {
  const resolved = hue ?? (kind === "company" ? hueFor(name) : tagHueFor(name));
  return <span aria-hidden={props["aria-label"] ? undefined : true} role={props["aria-label"] ? "img" : undefined}
    className={cx("fx-logo-tile", className)} data-kind={kind} data-hue={resolved} data-size={size} {...props}>
    {icon ?? initialsOf(name)}
  </span>;
}

export type FaceProps = Omit<SpanProps, "children"> & {
  /** The company's or person's name: its initials, and the default its hue is derived from. */
  name: string;
  /** A company is a square tile, a person a round avatar (canon 4.2); defaults to company. */
  kind?: "company" | "person";
  /** The hue stored on its record (canon 7.9), the same in every product; otherwise derived from `hueKey`. */
  hue?: PersonHue;
  /** A stable id (a record id) the default hue is derived from, so a rename keeps the face; defaults to the name. */
  hueKey?: string;
  /** Its logo, on a small white plate in place of the initials (a person's photo, for a person). */
  logo?: string | null;
  /** 20px in the rail, 24px in a list row or table; defaults to row. */
  size?: "rail" | "row";
  /** Accessible name and tooltip, for a face with no visible name beside it. */
  label?: string;
};
/**
 * A party's face (den canon v9, 4.2, "A group of things"): a company's logo on
 * a white plate where it has one, else its initials white on its stored hue's
 * mark, square; a person round, as `Avatar` draws them. One face for the rail
 * row and the collection table, so a company looks the same on both and in
 * every product. Colour repeats identity; the letters or the logo carry it.
 */
export function Face({ name, kind = "company", hue, hueKey, logo, size = "row", label, className, ...props }: FaceProps) {
  const resolved = hue ?? hueFor(hueKey ?? name);
  if (kind === "person") return <Avatar name={name} image={logo} size={size === "rail" ? "xs" : "sm"} hue={resolved} label={label} className={className} />;
  return <span {...props} className={cx("fx-face", className)} data-kind="company" data-hue={resolved} data-size={size} data-logo={logo ? "" : undefined}
    role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} title={label}>
    {logo ? <img src={logo} alt="" /> : initialsOf(name)}
  </span>;
}
