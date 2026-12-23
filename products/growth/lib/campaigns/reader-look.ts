import type { CSSProperties } from "react";
import { DEN } from "@codefox/shared/email/brand-tokens.ts";
import { mixHex, readableOn } from "@codefox/shared/email/shell.ts";
import { CONTENT_GREEN } from "@/lib/design/palette";

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * The accent a customer's reader sees on the company's pages (sign-up, confirmation, unsubscribe, preferences,
 * feedback): the company's colour from Foxden Admin in every accent role the den chassis defines, or the content
 * green when it has none; never Growth's own accent. The neutrals are set to the den's measured greys too, since
 * Growth's lean towards its colour.
 * When the chassis gains a role a product tints, add it to `ACCENT_ROLES`.
 */
export const ACCENT_ROLES = [
  "--fx-accent",
  "--fx-accent-ink",
  "--fx-accent-soft",
  "--fx-accent-soft-2",
  "--fx-accent-line",
  "--fx-accent-deep",
  "--fx-accent-fill",
  "--fx-accent-fill-ink",
  "--fx-accent-fill-hover",
  "--fx-focus",
  "--fx-pressed-ground",
  "--fx-pressed-edge",
  "--fx-ink",
  "--fx-ink-2",
  "--fx-muted",
  "--fx-muted-soft",
  "--fx-line",
  "--fx-line-soft",
  "--fx-line-strong",
  "--fx-control-line",
  "--fx-grey-ink",
  "--fx-grey-mark",
  "--fx-surface-2",
  "--fx-grey-soft",
  "--fx-surface-tint",
  "--fx-panel",
  "--fx-wash",
  "--fx-tag-grey-ink",
  "--fx-tag-grey-mark",
  "--fx-tag-grey-soft",
] as const;

export function readerAccent(accent: string | null): Record<(typeof ACCENT_ROLES)[number], string> {
  const fill = accent && HEX.test(accent) ? accent.toUpperCase() : CONTENT_GREEN.fill;
  // Words in the accent on white: the colour taken towards the ink until it reads (the email's link rule).
  const ink = mixHex(fill, DEN.ink, 0.4);
  const soft = mixHex(fill, DEN.surface, 0.9);
  const line = mixHex(fill, DEN.surface, 0.6);
  return {
    "--fx-accent": fill,
    "--fx-accent-ink": ink,
    "--fx-accent-soft": soft,
    "--fx-accent-soft-2": mixHex(fill, DEN.surface, 0.84),
    "--fx-accent-line": line,
    "--fx-accent-deep": mixHex(fill, DEN.ink, 0.5),
    "--fx-accent-fill": fill,
    "--fx-accent-fill-ink": readableOn(fill),
    "--fx-accent-fill-hover": mixHex(fill, DEN.ink, 0.14),
    "--fx-focus": ink,
    "--fx-pressed-ground": soft,
    "--fx-pressed-edge": line,
    "--fx-ink": DEN.ink,
    "--fx-ink-2": mixHex(DEN.ink, DEN.muted, 0.5),
    "--fx-muted": DEN.muted,
    "--fx-muted-soft": mixHex(DEN.muted, DEN.surface, 0.3),
    "--fx-line": DEN.border,
    "--fx-line-soft": mixHex(DEN.border, DEN.surface, 0.45),
    "--fx-line-strong": mixHex(DEN.border, DEN.muted, 0.2),
    "--fx-control-line": mixHex(DEN.ink, DEN.surface, 0.55),
    "--fx-grey-ink": DEN.muted,
    "--fx-grey-mark": mixHex(DEN.muted, DEN.surface, 0.35),
    "--fx-surface-2": DEN.ground,
    "--fx-grey-soft": DEN.ground,
    "--fx-surface-tint": DEN.ground,
    "--fx-panel": DEN.ground,
    "--fx-wash": DEN.ground,
    "--fx-tag-grey-ink": DEN.muted,
    "--fx-tag-grey-mark": mixHex(DEN.muted, DEN.surface, 0.35),
    "--fx-tag-grey-soft": DEN.ground,
  };
}

export const readerStyle = (accent: string | null): CSSProperties => readerAccent(accent) as CSSProperties;
