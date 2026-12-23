import type { ReactNode } from "react";
import { Face } from "@/packages/brand/react/Marks";
import type { Thing } from "@/packages/brand/react/Things";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { SpaceIconGlyph } from "./space-icons";

/** Decorative: the space's name always stands beside it. Server-safe, so a table renders it on the server. */

const spaceLogoHref = (slug: string, sha256: string) => `/s/${encodeURIComponent(slug)}/logo?v=${sha256}`;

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

export function thingOf(space: { slug: string; name: string; mark: Mark }, extra: Pick<Thing, "search"> = {}): Thing {
  const href = `/s/${space.slug}`;
  const { mark } = space;
  if (mark.kind === "initials") return { href, label: space.name, party: "company", hue: mark.hue, ...extra };
  if (mark.kind === "logo") return { href, label: space.name, party: "company", logo: spaceLogoHref(space.slug, mark.sha256), ...extra };
  const icon: ReactNode = <SpaceMark mark={mark} name={space.name} slug={space.slug} size="rail" />;
  return { href, label: space.name, icon, ...extra };
}
