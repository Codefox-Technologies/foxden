"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import { initialsOf } from "../../shared/src/format/index";
import { cx } from "./cx";
import type { PersonHue } from "./person-hues";
import { Icon } from "./icons";
import { Tooltip } from "./Popover";
import { useLocale } from "./locale";

/**
 * A person, drawn as a face rather than a name in a column.
 *
 * Four products wrote this primitive (Fennec, Culpeo, Pulse, the site) and
 * each picked its own palette: Fennec borrowed the chart ramp, Culpeo mixed
 * semantic tokens (so a person could come out danger-red), Pulse used
 * Tailwind's orange-500s. This is the one version, and its six tones are the
 * product's own accent rotated round the OKLCH hue wheel at a fixed lightness
 *, so an Arctic avatar looks like Arctic and a Corsac one like Corsac, no
 * tone is ever a status colour, and not one hex is typed to get there. The
 * lightness pair is `--fx-avatar-*` in den.css (and den-dark.css), measured
 * at ≥ 5.7:1 initials-on-wash over the whole hue wheel.
 *
 * The tone is a hash of the name, so the same person is the same colour on
 * every screen of every product. `image` is tried first and falls back to the
 * monogram when it fails, so an expired link never paints a broken-image glyph.
 *
 * Decorative by default (`aria-hidden`): the name beside it is what a screen
 * reader reads. Where the avatar stands ALONE, a stack, an assignee cell with
 * no text, pass `label` (usually the name) and it becomes an `img` with a
 * hover tooltip.
 */

const TONES = 6;

export function toneOf(name: string): number {
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % TONES;
}

/** Signature state shown by the corner badge, separately from the person hue. */
export type AvatarStatus = "signed" | "viewed" | "declined" | "waiting";

export type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

/** Displays a person or agent face with an image fallback, optional status and accessible label. */
export function Avatar({
  name,
  image,
  mark,
  responseStatus,
  status,
  tier,
  size = "sm",
  label,
  hue,
  person,
  className,
  style,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  /** A display name or an email; initials come from either. */
  name: string;
  /** Photo URL; a missing or failed image falls back to initials. */
  image?: string | null;
  /** An agent head replaces the monogram and photo. */
  mark?: ReactNode;
  /** Signature state shown in a 12px corner badge and included in the accessible name. */
  status?: AvatarStatus;
  /** Attendance response shown on the face and included in its accessible description. */
  responseStatus?: "needsAction" | "declined" | "tentative" | "accepted";
  /** Membership tier used for the face marker and accessible description. */
  tier?: "member" | "invited" | "external";
  /** Avatar size register; defaults to "sm". */
  size?: AvatarSize;
  /** Accessible name + tooltip, for an avatar with no visible name beside it. */
  label?: string;
  /**
   * The person's stored hue as resolved for this surface (den canon v9,
   * `person-hues.ts`), drawn only where a product has opted in to v9. Unset,
   * the avatar renders exactly as before.
   */
  hue?: PersonHue;
  /**
   * The person's stable id (a user id, a contact id; never a display name). Inside a
   * `PersonHueSurface` it joins the surface, where no two people share a hue (canon 7.9). Unset,
   * the face renders exactly as before.
   */
  person?: string | null;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [loadedImage, setLoadedImage] = useState<string | null>(null);
  const m = useLocale().messages.people;
  const statusWords = responseStatus && m.responses[responseStatus];
  const tierWords = tier && m.tiers[tier];
  const signingWords = status && m.signing[status];
  const description = [label ?? props["aria-label"] ?? (status ? name : undefined), statusWords, tierWords, signingWords].filter(Boolean).join(m.separator);
  const face = (
    <span
      className={cx("fx-avatar", `fx-avatar-${size}`, (responseStatus || tier) && "fx-avatar-attendee", status && "fx-avatar-badged", className)}
      style={{ position: "relative", overflow: status ? "visible" : "hidden", ...style }}
      data-tone={toneOf(name)}
      data-hue={hue}
      data-person={person || undefined}
      data-hue-stored={person ? hue : undefined}
      data-response={responseStatus}
      data-tier={tier}
      data-status={status}
      title={status ? description : !label && (responseStatus || tier) ? [name, statusWords, tierWords].filter(Boolean).join(m.separator) : undefined}
      {...(label || props["aria-label"] ? { role: "img", "aria-label": description } : { "aria-hidden": true })}
      {...props}
      {...(status ? { role: "img", "aria-label": description, "aria-hidden": undefined } : {})}
    >
      {mark != null ? <span className="fx-avatar-mark">{mark}</span> : initialsOf(name)}
      {mark == null && image && image !== failedImage ? (
        <img
          src={image}
          alt=""
          aria-hidden="true"
          loading="lazy"
          referrerPolicy="no-referrer"
          ref={(node) => {
            if (!node?.complete) return;
            if (node.naturalWidth === 0) setFailedImage(image);
            else setLoadedImage(image);
          }}
          onLoad={() => setLoadedImage(image)}
          onError={() => setFailedImage(image)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", opacity: loadedImage === image ? 1 : 0, ...(status ? { borderRadius: "inherit" } : {}) }}
        />
      ) : null}
      {status && <span className="fx-avatar-status" aria-hidden="true">{status === "waiting" ? null : <Icon name={status === "signed" ? "check" : status === "viewed" ? "eye" : "x"} size={12} />}</span>}
      {tier && tier !== "external" && <span className="fx-avatar-tier" aria-hidden="true" />}
    </span>
  );
  return label ? <Tooltip content={description}>{face}</Tooltip> : face;
}

/**
 * Who is on something, in the space of one name: overlapping faces, each
 * named on hover, then `+N` for the rest. The whole list is also the stack's
 * accessible name, so nothing is only visible to a pointer.
 */
export function AvatarStack({
  people,
  max = 4,
  size = "sm",
  className,
}: {
  /** People in display order; an empty list renders nothing. */
  people: readonly {
  /** Display name used for initials and the accessible name. */
  name: string;
  /** Photo URL; a missing or failed image falls back to initials. */
  image?: string | null;
  /** Stored person hue resolved for this surface. */
  hue?: PersonHue;
  /** The person's stable id, joining a `PersonHueSurface` (see `Avatar`). */
  person?: string | null;
  /** Optional signature state on this person's face. */
  status?: AvatarStatus;
}[];
  /** Maximum visible slots, including the overflow count; defaults to 4. */
  max?: number;
  /** Size of every face in the stack; defaults to "sm". */
  size?: AvatarSize;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const m = useLocale().messages.people;
  if (people.length === 0) return null;
  const shown = people.slice(0, people.length > max ? max - 1 : max);
  const rest = people.length - shown.length;
  return (
    <span role="group" aria-label={people.map((p) => p.name).join(m.separator)} className={cx("fx-avatar-stack", className)}>
      {shown.map((p, i) => (
        <Avatar key={`${p.name}-${i}`} name={p.name} image={p.image} size={size} label={p.name} hue={p.hue} person={p.person} status={p.status} />
      ))}
      {rest > 0 ? (
        <Tooltip content={people.slice(shown.length).map((p) => p.name).join(m.separator)}>
          <span className={cx("fx-avatar", `fx-avatar-${size}`, "fx-avatar-more")} aria-hidden="true">
            +{rest}
          </span>
        </Tooltip>
      ) : null}
    </span>
  );
}

/**
 * Avatar + name + optional secondary line, the unit every "owner",
 * "assignee", "invited by" and member row draws. Use it wherever a person is
 * named in a list or a detail header; a bare name is for running prose.
 */
export function Person({
  name = "",
  empty,
  you,
  youOnly,
  mark,
  image,
  detail,
  status,
  size = "sm",
  variant = "body",
  hue,
  person,
  className,
  children,
  ...props
}: ComponentProps<"span"> & {
  /** Display name used for the face and printed name; defaults to an empty string. */
  name?: string;
  /** Shows the generic person mark and "Unassigned" label. */
  empty?: boolean;
  /** Adds a "You" label after the name. */
  you?: boolean;
  /** Replaces the printed name with "You". */
  youOnly?: boolean;
  /** Custom face mark, such as an agent head, replacing the photo and initials. */
  mark?: ReactNode;
  /** Photo URL; a missing or failed image falls back to initials. */
  image?: string | null;
  /** The person's resolved hue (see `Avatar`). */
  hue?: PersonHue;
  /** The person's stable id, joining a `PersonHueSurface` (see `Avatar`). */
  person?: string | null;
  /** Optional signature state on the face, announced with the person name. */
  status?: AvatarStatus;
  /** A second line: an email, a role, "joined 3 days ago". */
  detail?: ReactNode;
  /** Avatar size register; defaults to "sm". */
  size?: AvatarSize;
  /**
   * Type of the name: "title" when the name heads a card or pane (Source Sans
   * 3 16px 600, the card-title register), "body" everywhere else; defaults to
   * "body". A title's detail wraps rather than ellipsising, since nothing
   * shares its line. Drawn only under the kit.
   */
  variant?: "body" | "title";
  /** Additional CSS classes joined to the component classes. */
  className?: string;
  /** Replaces the printed name (e.g. a link wrapping it); `name` still picks the face. */
  children?: ReactNode;
}) {
  const m = useLocale().messages.people;
  return (
    <span className={cx("fx-person", empty && "fx-person-empty", className)} data-variant={variant === "title" ? "title" : undefined} {...props}>
      <Avatar name={name} image={empty ? undefined : image} size={size} hue={hue} person={empty ? undefined : person} status={empty ? undefined : status} mark={empty ? <Icon name="user" /> : mark} />
      <span className="fx-person-text">
        <span className="fx-person-name">{empty ? m.unassigned : youOnly ? <span className="fx-person-you" data-only="">{m.you}</span> : <>{children ?? name}{you && <> <span className="fx-person-you">{m.you}</span></>}</>}</span>
        {detail ? <span className="fx-person-detail">{detail}</span> : null}
      </span>
    </span>
  );
}
