import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { productName } from "@/lib/workspace-products";

const BY_ID = new Map(SUITE_APPS.map((app) => [app.id, app]));

/**
 * Each product's real mark, copied once from the brand package into this app's
 * `public/logos/` — `assets/den/v9/{arctic,fennec,corsac,pampas,culpeo,cape,vulpes}.svg` and
 * `assets/machine/{pulse,admin}.svg`. This console has no
 * build step that reaches across products, so these are static copies, not a
 * live reference; re-copy by hand if a mark changes (`public/brand/README.md`
 * carries the `cmp` check).
 *
 * **Every one is the Final production vector.** Fennec used to be served here
 * as a 1000px PNG lifted from the CRM's app icon — which is `assets/den/
 * fennec.png`'s lineage, and brand.md §6 lists that raster as *Reference* while
 * `den/fennec.svg` is the *Final vector*. Serving the reference raster for one
 * of three marks made Fennec the only product in the switcher that softened on
 * a retina tile. Take the vector column; the rasters are trace sources.
 *
 * An id with no entry here (a future product with no asset yet) falls back to
 * the letter mark below rather than a broken `<img>`.
 */
const LOGOS: Partial<Record<AppId, string>> = {
  recall: "/logos/arctic.svg",
  fennec: "/logos/fennec.svg",
  corsac: "/logos/corsac.svg",
  pulse: "/logos/pulse.svg",
  management: "/logos/admin.svg",
  pampas: "/logos/pampas.svg",
  communications: "/logos/culpeo.svg",
  cape: "/logos/cape.svg",
  library: "/logos/vulpes.svg",
};

/**
 * Marks that ship their own ground. The den species heads are transparent art
 * and want the neutral tile below; the machine glyph row — Admin and Pulse —
 * is drawn *on* its ink tile at a fixed 22% corner radius (brand.md §4 — "the tile rides its own ink
 * ground on every surface"), so framing one in a second tile draws a box inside
 * a box and shrinks the glyph for nothing.
 */
const SELF_GROUNDED: ReadonlySet<AppId> = new Set<AppId>(["management", "pulse"]);

/** Human-facing product identity for an otherwise compatibility-stable app id. */
export function appDisplayName(appId: AppId): string {
  return BY_ID.get(appId)?.name ?? appId;
}

/** Public asset used for a product id, exposed for display-contract tests. */
export function appLogoPath(appId: AppId): string | null {
  return LOGOS[appId] ?? null;
}

/**
 * Presentation boundary for service/action messages that intentionally carry
 * persisted app ids. Keep those internal strings exact; brand them only as
 * they enter the rendered console.
 */
export function appMessageForDisplay(message: string): string {
  return message
    .replace(/\brecall\.codefox\.ai\b/gi, "meet.codefox.ai")
    .replace(/\brecall\b/gi, "Arctic");
}

/**
 * The suite's mark — the product's real logo where this app has a copy of
 * one, otherwise its two-letter initials tinted in the product's own brand
 * color. Either way it renders identically wherever a product appears in this
 * console (a table row, a badge, the switcher), because both read from the
 * same `SUITE_APPS`/`LOGOS` lookup.
 *
 * The logo case gets a plain, neutral tile (`--color-surface` + a hairline
 * border) rather than a brand-color fill behind it: every real mark is
 * already full-color art on a transparent background, so stacking a second,
 * *different*-color square behind it doubles up on color for no reason and
 * fights the logo instead of framing it. The brand color still does real
 * work — it is what the letter-mark fallback below uses to stay
 * recognizable as "this product" with no art at all.
 *
 * Two variants for the letter-mark fallback, because the same hue fails
 * contrast one way and passes the other:
 *
 *  - `tinted` (default, for inline use in tables/badges): the color as text
 *    on a ~15% wash of itself. Same shape as this file's own `Badge` "brand"
 *    tone, which is already the contrast pattern this console's dark surface
 *    is built around.
 *  - `solid` (for the switcher's larger tiles): a full-color fill. Every hue
 *    in `SUITE_APPS` fails 4.5:1 — and fails 3:1 large-text too — against
 *    white, but clears ~7.5:1 against `--color-ink`, so solid fill always
 *    pairs with ink text, never white.
 *
 * An app id absent from `SUITE_APPS` (a future id this console hasn't been
 * told about yet) still renders — a neutral mark from its own initials —
 * rather than throwing on a value the database already has.
 */
export function AppMark({
  appId,
  variant = "tinted",
  className = "size-5",
}: {
  appId: AppId;
  variant?: "solid" | "tinted";
  className?: string;
}) {
  const app = BY_ID.get(appId);
  const color = app?.color ?? "#78716c";
  const logo = appLogoPath(appId);

  if (logo) {
    const grounded = SELF_GROUNDED.has(appId);
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md ${
          grounded ? "" : "border border-line-strong bg-surface"
        } ${className}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a fixed,
            locally-hosted brand asset; next/image's remote-pattern config
            buys nothing for a file that already lives in this app's public/. */}
        {/* 15.2%, not a round 15: brand.md §4 sets a standalone head's
            clearspace at the tile corner radius, 112/512 of the mark's own
            edge. A 512 mark inside 112 of clearspace a side is 512/736 of the
            box, so the padding is 112/736 = 15.2% of the tile: the 14% this
            shipped with put the border inside the head's clear zone. */}
        <img
          src={logo}
          alt=""
          className={`size-full object-contain ${grounded ? "" : "p-[15.2%]"}`}
        />
      </span>
    );
  }

  const mark = app?.mark ?? appId.slice(0, 2).toUpperCase();
  const style =
    variant === "solid"
      ? { backgroundColor: color, color: "var(--color-ink)" }
      : { backgroundColor: `${color}26`, color };

  // The letters are drawn in a viewBox so they scale with the tile a caller
  // sizes (`size-4` to `size-8`): no type size is set anywhere, and the mark
  // keeps the 9-in-20 proportion it always had at the default `size-5`.
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md font-bold uppercase ${className}`}
      style={style}
    >
      <svg viewBox="0 0 20 20" className="size-full" fill="currentColor">
        <text x="10" y="10" dominantBaseline="central" textAnchor="middle" fontSize="9">
          {mark}
        </text>
      </svg>
    </span>
  );
}

/**
 * A mark plus the product's display name — the drop-in replacement for the
 * tables that used to render `grant.app`/`event.app` as raw, unstyled text.
 */
export function AppLabel({ appId, className = "" }: { appId: AppId; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <AppMark appId={appId} />
      <span className="text-fg">{productName(appId)}</span>
    </span>
  );
}
