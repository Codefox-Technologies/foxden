"use client";

import { useState, type ReactNode } from "react";
import { initialsOf } from "@codefox/shared/format";
import { toneOf } from "@brand/react/Avatar";
import { nameFromEmail } from "@/lib/attendees";
import { cn } from "@/lib/utils";
import { withBasePath } from "@codefox/shared/http/base-path";

/**
 * The email is only ever drawn as text or in `title`, never logged. The photo comes from `image` for somebody
 * outside the org, else from `/api/people/image`, whose 204 falls back to initials.
 */

type AttendeeResponseStatus =
  | "needsAction"
  | "declined"
  | "tentative"
  | "accepted";

/** `member` has an account here, `invited` is in the org without one, `external` is outside it. */
export type AttendeeTier = "member" | "invited" | "external";

export function attendeeTier({
  isOrgMember,
  userId,
}: {
  isOrgMember?: boolean;
  userId?: string;
}): AttendeeTier {
  if (!isOrgMember) return "external";
  return userId ? "member" : "invited";
}

export interface AttendeeAvatarProps {
  displayName?: string;
  email: string;
  /** Drawn directly, unless they are in the org. */
  image?: string;
  responseStatus?: AttendeeResponseStatus;
  isOrgMember?: boolean;
  userId?: string;
  tier?: AttendeeTier;
  self?: boolean;
  /** Pixels. Default 24. */
  size?: 20 | 24 | 28;
  /** Without it the chip is plain and not focusable. */
  onClick?: (email: string) => void;
  className?: string;
}

const SIZE_CLASS: Record<NonNullable<AttendeeAvatarProps["size"]>, string> = {
  20: "h-5 w-5 text-xs",
  24: "h-6 w-6 text-xs",
  28: "h-7 w-7 text-xs",
};

const STATUS_BORDER: Record<AttendeeResponseStatus, string> = {
  accepted: "border-success",
  declined: "border-danger",
  tentative: "border-warning",
  needsAction: "border-border",
};

/*
 * The dot and the outline alone carry the tier, so they need 3:1 (WCAG 1.4.11) on every surface in both
 * themes. --muted-foreground is at least 4.28:1; --border-strong is under 1.7:1, so never use it here. The
 * member dot is only 2.79:1 on the light --surface-2, a known weak spot. An external who answered keeps that
 * colour, with the dashes carrying the tier. The initials keep the suite's `fx-avatar` tone.
 */
const TIER_DOT: Record<AttendeeTier, string | null> = {
  member: "bg-accent",
  invited: "bg-muted-foreground",
  external: null,
};

function proxyUrl(email: string): string {
  return withBasePath(`/api/people/image?email=${encodeURIComponent(email)}`);
}

export function AttendeeAvatar({
  displayName,
  email,
  image,
  responseStatus = "needsAction",
  isOrgMember = false,
  userId,
  tier,
  self = false,
  size = 24,
  onClick,
  className,
}: AttendeeAvatarProps): ReactNode {
  const [imgFailed, setImgFailed] = useState(false);

  const resolvedTier = tier ?? attendeeTier({ isOrgMember, userId });
  const external = resolvedTier === "external";
  const interactive = !!onClick;

  // "john.smith@…" becomes "John Smith", so the initials read like a person.
  const baseName = displayName?.trim() || nameFromEmail(email);
  const domain = email.split("@")[1] ?? "";
  const affiliation = external
    ? domain
      ? ` · external · ${domain}`
      : " · external"
    : resolvedTier === "member"
      ? " · in-org"
      : " · in-org · no account yet";
  const title = `${baseName}${self ? " (You)" : ""}, ${email}, ${responseStatus}${affiliation}`;

  const rootClasses = cn(
    "relative inline-flex items-center justify-center rounded-full border-2 bg-surface-2 font-medium select-none",
    "text-foreground",
    SIZE_CLASS[size],
    // The neutral status border is too faint to read as an outline.
    external && responseStatus === "needsAction"
      ? "border-muted-foreground"
      : STATUS_BORDER[responseStatus],
    external && "border-dashed",
    interactive &&
      "hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-focus-ring transition-[filter]",
    className,
  );

  // A colleague's stored photo is from when the meeting was saved; the proxy knows the current one.
  const imgSrc = isOrgMember || !image ? proxyUrl(email) : image;

  const inner = (
    <>
      {!imgFailed ? (
        // eslint-disable-next-line @next/next/no-img-element -- external Google
        // profile images / image-proxy redirects; not worth wiring `next/image`
        // remote-domain config for a 24px avatar.
        <img
          src={imgSrc}
          alt=""
          loading="lazy"
          className="h-full w-full rounded-full object-cover"
          onError={() => setImgFailed(true)}
        />
      ) : (
        // `fx-avatar` and the name's tone, so a person has the same colour in every product.
        <span
          aria-hidden="true"
          data-tone={toneOf(baseName)}
          className="fx-avatar h-full w-full [font-size:inherit]"
        >
          {initialsOf(baseName)}
        </span>
      )}
      {TIER_DOT[resolvedTier] && (
        <span
          aria-hidden="true"
          className={cn(
            "absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full",
            TIER_DOT[resolvedTier],
          )}
        />
      )}
    </>
  );

  if (interactive) {
    return (
      <button
        type="button"
        className={rootClasses}
        title={title}
        onClick={() => onClick(email)}
      >
        {inner}
      </button>
    );
  }

  return (
    <span className={rootClasses} title={title}>
      {inner}
    </span>
  );
}
