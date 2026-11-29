"use client";

import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { initialsOf } from "@codefox/shared/format";
import { toneOf } from "@brand/react/Avatar";
import { nameFromEmail } from "@/lib/attendees";
import { cn } from "@/lib/utils";
import { withBasePath } from "@codefox/shared/http/base-path";

/**
 * Shared attendee-avatar primitive. Consolidates the visual — colored border by
 * response status, tier dot/outline, image with cascading fallback to initials,
 * native `title` tooltip — that was previously duplicated inline in
 * `EventDetailsPopover.tsx` and `MeetingView.tsx`.
 *
 * Three tiers (see `AttendeeTier`): the chip says how much the product knows
 * about this person, and only the tier that has something to open is clickable.
 * A caller passing `onClick` for a whole list no longer produces chips that
 * open an empty popover — the component drops the handler for those tiers.
 *
 * Image resolution cascade:
 *   1. `image` prop, if provided (skips the proxy)
 *   2. `/api/people/image?email=…` proxy (added in T11)
 *   3. Initials fallback on <img onError> (works even before T11 lands — the
 *      proxy 404 flips `imgFailed` and initials render)
 *
 * PII: the email only ever renders into the DOM as text or in the `title`
 * attribute — never logged.
 */

export type AttendeeResponseStatus =
  | "needsAction"
  | "declined"
  | "tentative"
  | "accepted";

/**
 * How much of this person the product actually knows.
 *
 *  - `member`   — in the org and has an account here. Their name resolves, their
 *                 other meetings are reachable, so the chip is a link.
 *  - `invited`  — in the org, no account yet. Nothing to open; a chip that looks
 *                 clickable and opens an empty popover is worse than a quiet one.
 *  - `external` — outside the org. Shown with their domain, because "who else is
 *                 in this call" is the question an outlined chip has to answer.
 *
 * Interactivity follows the tier, not the caller: only `member` is clickable.
 * The component owns that decision because every caller that renders a list of
 * attendees passes one handler for the whole list.
 */
export type AttendeeTier = "member" | "invited" | "external";

/**
 * Tier from what the call site already knows. Exported so a caller that renders
 * tiers side by side (a legend, a grouped list) derives them the same way.
 */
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
  /** If set, rendered directly (skips the proxy). */
  image?: string;
  responseStatus?: AttendeeResponseStatus;
  isOrgMember?: boolean;
  /** `users.id`, when this attendee resolved to an account. Feeds the tier. */
  userId?: string;
  /** Overrides the derived tier. Callers that already know it can pass it. */
  tier?: AttendeeTier;
  self?: boolean;
  /** Pixel size; maps to Tailwind sizing. Default 24. */
  size?: 20 | 24 | 28;
  /**
   * Click handler. The event is forwarded so callers that need to anchor a
   * follow-up popover to the avatar can reach for `ev.currentTarget`. Existing
   * call sites that pass `(email) => …` still work — the event is a trailing
   * positional arg they simply ignore.
   *
   * Honoured for `member` only. Passing it for an `invited` or `external`
   * attendee renders a plain, non-focusable chip rather than a dead button.
   */
  onClick?: (email: string, ev: ReactMouseEvent<HTMLElement>) => void;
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
 * Tier treatment, and the contrast arithmetic behind each choice.
 *
 * Measured with lib/wcag.ts `contrastRatio` against every surface an avatar can
 * land on (--background / --surface / --surface-2 / --elevated / --accent-soft)
 * in both themes; the worst case of the ten is quoted. Floor is WCAG 1.4.11's
 * 3:1 for non-text UI, since the dot and the outline are the only thing
 * carrying the tier.
 *
 *   member   — the accent dot, exactly as before this file grew tiers. Left
 *              untouched deliberately: it is the pre-existing treatment (2.79:1
 *              on light --surface-2, its own known weak spot) and this change
 *              is not the place to retune it. Its meaning is carried by the
 *              chip being interactive, not by the dot alone.
 *   invited  — the same dot in --muted-foreground. Worst case 4.28:1 (dark
 *              --elevated); light --surface-2 4.44:1, dark --surface-2 4.69:1.
 *   external — a dashed outline instead of a dot. The plan named
 *              --border-strong for it, but that token measures 1.25–1.65:1
 *              across the ten pairings — a tier signal nobody can see. Drawn in
 *              --muted-foreground instead (same 4.28:1 floor as the invited
 *              dot), and only when the response status has no colour of its
 *              own; an external who accepted or declined keeps that colour,
 *              with the dashes carrying the tier.
 *
 * The initials wear the suite's avatar tone (`fx-avatar`, ≥ 5.7:1 initials on
 * wash by construction in packages/brand), on every tier: the tier is the dot
 * and the outline, and a person's colour has to match the rest of the suite.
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
  // Only a `member` chip does anything when clicked, so only a `member` chip
  // gets to look and behave like a control.
  const interactive = resolvedTier === "member" && !!onClick;

  // No displayName from calendar/users → derive one from the email's local
  // part ("john.smith@…" → "John Smith") so initials read like a person, not
  // the first two letters of an address. The raw email still shows in `title`.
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
    // An external's dashes need something to be drawn in; the neutral status
    // border is too faint to read as a deliberate outline.
    external && responseStatus === "needsAction"
      ? "border-muted-foreground"
      : STATUS_BORDER[responseStatus],
    external && "border-dashed",
    interactive &&
      "hover:brightness-110 focus:outline-none focus:ring-2 focus:ring-focus-ring transition-[filter]",
    className,
  );

  const imgSrc = image ?? proxyUrl(email);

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
        // The suite's monogram: `fx-avatar` + the name's tone, so a person is
        // the same colour here as in every other product. The chip keeps its
        // own size, status border and tier dot; only the wash is shared.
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
        onClick={(ev) => onClick?.(email, ev)}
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
