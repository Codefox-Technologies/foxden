import type { ReactNode } from "react";
import { Face } from "@/packages/brand/react/Marks";
import type { Thing } from "@/packages/brand/react/Things";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { SpaceIconGlyph } from "./space-icons";

/**
 * A space's mark, as `markOf` (lib/spaces/look.ts) chose it on the server: its logo on the face's white plate, its
 * emoji, its icon, or its initials on its hue, square (den canon v9, 4.2, a group of things: `Face`). The rail draws
 * it at the rail's sizes (an icon or emoji in the 18px icon box, a face at 20px), a list at a row's (16px, 24px).
 * Decorative: the space's name always stands beside it. Server-safe, so a table renders it on the server.
 */

/** Where a space's logo is served (`app/(app)/s/[slug]/logo`), named by its hash so it is cached for good. */
export const spaceLogoHref = (slug: string, sha256: string) => `/s/${encodeURIComponent(slug)}/logo?v=${sha256}`;

export function SpaceMark({ mark, name, slug, size = "row" }: { mark: Mark; name: string; slug: string; size?: "rail" | "row" }) {
  switch (mark.kind) {
    case "logo":
      return <Face name={name} logo={spaceLogoHref(slug, mark.sha256)} size={size} />;
    case "initials":
      return <Face name={name} hue={mark.hue} size={size} />;
    case "emoji":
      return (
        <span className="lib-mark-emoji" data-size={size} aria-hidden>
          {mark.emoji}
        </span>
      );
    case "icon":
      return <SpaceIconGlyph name={mark.name} size={size === "rail" ? 18 : 16} />;
  }
}

/**
 * A space as one of a group's things (`thingsGroup`, packages/brand/react/Things.tsx): a face where its mark is
 * one (its logo or its initials, square, as a company's), else its icon or emoji as the row's icon.
 */
export function thingOf(space: { slug: string; name: string; mark: Mark }, extra: Pick<Thing, "search"> = {}): Thing {
  const href = `/s/${space.slug}`;
  const { mark } = space;
  if (mark.kind === "initials") return { href, label: space.name, party: "company", hue: mark.hue, ...extra };
  if (mark.kind === "logo") return { href, label: space.name, party: "company", logo: spaceLogoHref(space.slug, mark.sha256), ...extra };
  const icon: ReactNode = <SpaceMark mark={mark} name={space.name} slug={space.slug} size="rail" />;
  return { href, label: space.name, icon, ...extra };
}
