"use client";
import { cn } from "@/lib/utils";
import { BRAND, splitByline } from "@/lib/brand";
import { useBrand } from "@/components/Providers";

/**
 * `/brand/arctic.svg` is a copy of `packages/brand/assets/den/v9/arctic.svg`: regenerate it, never edit it
 * here. The app id stays `recall`.
 * A workspace can upload its own mark with any proportions, so the image is letterboxed (`object-contain`) in
 * a box that stays square: the layout around it depends on the size.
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
 * Use the lockup as shipped, never re-set in live text. `height` is the cap-band height in px. `ground` pins
 * one master where the ground does not follow the theme: the rail is dark in the light theme too.
 * `--arctic-lockup-h` comes first so a stylesheet can set the size, which an inline height would outrank.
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

  // The shipped SVGs have "ARCTIC MEET" in their paths, so a renamed install with no art of its own gets live
  // text.
  if (!brand.lockupLight || !brand.lockupDark) {
    return (
      <span
        role="img"
        aria-label={label}
        // Not shrink-0: live text has to shrink for `truncate` to work, or a long name crushes its neighbours.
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
 * The parent orange here is the one allowed exception to the orange-text rule. Never recolour it, and never
 * show it beside the Codefox wordmark.
 */
export function Byline({ className }: { className?: string }) {
  const brand = useBrand();
  // BRAND_BYLINE="none" means no attribution.
  if (!brand.byline) return null;
  // Only the shipped "Codefox" gets the parent orange, a reviewed 2.5:1 exception. A custom byline takes the
  // surface's ink, or it would fail contrast.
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
