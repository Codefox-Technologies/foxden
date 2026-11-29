"use client";
import { cn } from "@/lib/utils";
import { BRAND, splitByline } from "@/lib/brand";
import { useBrand } from "@/components/Providers";

/**
 * Arctic — the arctic-fox species head from @codefox/brand (den family).
 * `/brand/arctic.svg` is a documented copy of
 * `packages/brand/assets/den/v9/arctic.svg` (the "arctic recut", painted
 * in the canon v9's sea-glass teal):
 * regenerate from the brand package; never edit or redraw it here (law 06).
 * The lockups below resolve to the suite's generated art
 * (`@brand/react/product-art.data.ts`) unless this install overrides them.
 * The head carries teal detail fills, so one asset reads whole on both
 * grounds — no per-theme swap needed for the mark alone.
 *
 * The app id stays `recall` (env vars, routes, registry keys); the mark and
 * every user-visible string say Arctic.
 *
 * `brand.mark` is not always the shipped square SVG: a workspace can upload
 * its own raster (Settings -> Branding, `org_branding.mark_image`), and
 * nothing validates its pixel dimensions — only its MIME and byte size
 * (`lib/org-brand.ts`). Every call site here is a square slot whose geometry
 * other things are laid out against (the 22px collapsed rail, the 18px round
 * launcher pip, the 20px dialog row, the 56px hero), so the box stays
 * `size × size` and the image is LETTERBOXED inside it with `object-contain`.
 * Without that, a wide wordmark is stretched to a square — and the Settings
 * preview, which has always been `object-contain`, would be showing an admin
 * something the chrome does not render.
 */
export function ArcticMark({
  size = 24,
  className,
  alt = "",
}: {
  size?: number;
  className?: string;
  alt?: string;
}) {
  const brand = useBrand();
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={brand.mark}
      alt={alt}
      aria-hidden={alt ? undefined : true}
      draggable={false}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={cn("shrink-0 select-none object-contain", className)}
    />
  );
}

/**
 * The shipped ARCTIC · MEET lockup (head + wordmark + descriptor), as the two
 * masters from `packages/brand/assets/den/arctic-lockup-on-*.svg` (served as
 * the suite's generated art, lib/brand.ts) swapped per theme. Use as shipped, never re-set in live text. Founder
 * direction: this is the default brand device everywhere it fits —
 * auth screens, sidebar, page headers (canon §5: the descriptor drops in
 * tight spaces).
 * `height` is the rendered cap-band height in px (the SVGs are ink-tight).
 *
 * `ground` pins one master when the ground does not follow the theme. Under
 * den canon v9 the rail and the phone drawer are the species' deep in the
 * light theme too, so the on-light master there would be a dark wordmark on
 * a dark rail; the rail passes `ground="dark"`. Left out, the master follows
 * the theme, which is right for every ground that does (the auth card).
 *
 * The image's height reads `--arctic-lockup-h` first, so a surface whose
 * stylesheet sets the size can: the v9 rail head measures 26px (canon §4.2,
 * app/globals.css), which an inline height alone would outrank.
 */
export function ArcticLockup({
  height = 40,
  className,
  alt,
  ground,
}: {
  height?: number;
  className?: string;
  alt?: string;
  ground?: "light" | "dark";
}) {
  const brand = useBrand();
  const label = alt ?? [brand.name, brand.descriptor].filter(Boolean).join(" ");

  // A renamed install with no lockup art of its own: the shipped SVGs have
  // "ARCTIC MEET" baked into their paths, so live text is the only honest
  // fallback. Sized off `height` so call sites keep their existing rhythm.
  if (!brand.lockupLight || !brand.lockupDark) {
    return (
      <span
        role="img"
        aria-label={label}
        // NOT shrink-0 (the image branch below keeps it): live text has to be
        // allowed to shrink for `truncate` to engage, or a long name crushes
        // whatever shares its row — measured at 4.7px of a 32px button.
        className={cn("inline-flex min-w-0 select-none items-center", className)}
        style={{ gap: height * 0.3 }}
      >
        <ArcticMark size={height * 1.25} />
        <span
          className="truncate font-display font-semibold tracking-tight text-foreground"
          style={{ fontSize: height * 0.9, lineHeight: 1 }}
        >
          {brand.name}
        </span>
      </span>
    );
  }

  return (
    <span
      role="img"
      aria-label={label}
      className={cn("inline-flex shrink-0 select-none", className)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={brand.lockupLight}
        alt=""
        aria-hidden
        draggable={false}
        style={{ height: `var(--arctic-lockup-h, ${height}px)`, width: "auto" }}
        className={ground === "dark" ? "hidden" : ground === "light" ? undefined : "dark:hidden"}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={brand.lockupDark}
        alt=""
        aria-hidden
        draggable={false}
        style={{ height: `var(--arctic-lockup-h, ${height}px)`, width: "auto" }}
        className={ground === "dark" ? undefined : ground === "light" ? "hidden" : "hidden dark:block"}
      />
    </span>
  );
}

/**
 * The inline byline device — "by Codefox" — locked canon: "Codefox" in the
 * display face (Sora) at 600 in THE parent orange, the one drop of parent
 * colour inside Arctic's sovereign palette and the ONE baselined exception to
 * the orange-text gate. Never restyle it into the Arctic accent, and never
 * show it in the same view as the Codefox anchor wordmark.
 */
export function Byline({ className }: { className?: string }) {
  const brand = useBrand();
  // BRAND_BYLINE="none" is a deliberate "no attribution" — render nothing.
  if (!brand.byline) return null;
  // "by Codefox" → prefix + the attributed name. Only the shipped "Codefox"
  // gets the parent orange: it is a reviewed 2.5:1 exception for that one word
  // (see splitByline), and a custom byline in the same colour would be an
  // unreviewed contrast failure. Custom text takes the surface's ink instead.
  const { prefix, attributed, orange } = splitByline(brand.byline);
  return (
    <span className={cn("text-xs leading-none text-muted", className)}>
      {prefix}
      <b
        className={cn("font-display font-semibold", !orange && "text-foreground")}
        style={orange ? { color: BRAND.byline.codefox } : undefined}
      >
        {attributed}
      </b>
    </span>
  );
}
