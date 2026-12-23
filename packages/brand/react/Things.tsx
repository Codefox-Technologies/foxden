import type { ReactNode } from "react";
import type { Destination } from "./CommandPalette";
import { Icon } from "./icons";
import { Face } from "./Marks";
import { RAIL_MESSAGES, type RailMessages } from "./messages/rail";
import type { PersonHue } from "./person-hues";
import type { RailGroup, RailItem } from "./Rail";
import { capThings, type ThingOrder } from "./things-state";
export { capThings, THINGS_CAP, type ThingOrder } from "./things-state";

/**
 * A rail group of one of an organisation's many things (companies, people), not the product's fixed destinations.
 * Its name and plural are configuration, never assumed. Capped to pinned then recent rows, the current one always
 * shown. No counts, dots or `g` letters: the rows change as people work.
 * Returns the `RailGroup` for `Rail` and every thing, the hidden ones too, as `destinations` for `SuiteKeys`, so
 * Ctrl K reaches a row the cap leaves out. Server-safe.
 */
export type Thing = {
  /** The thing's page. Also its identity for pins, recents and the current page. */
  href: string;
  /** Its name, as the organisation wrote it. */
  label: string;
  /** A party draws its face; a kind of thing keeps `icon`. */
  party?: "company" | "person";
  /** The hue stored on its record. */
  hue?: PersonHue;
  /** A stable id its default hue comes from (its record id). */
  hueKey?: string;
  /** Its logo or photo. */
  logo?: string | null;
  /** The kind icon, or the icon or emoji its organisation chose, for a row that is not a party. */
  icon?: ReactNode;
  /** Extra words the palette matches. */
  search?: readonly string[];
};

export type ThingsGroupOptions = ThingOrder & {
  /** The group's id for its remembered fold state; defaults to the label. */
  id?: string;
  /** The group's heading, as the organisation named it ("Clients"). */
  label: string;
  /** The plural the All row reads, as the organisation named it ("clients"). */
  plural: string;
  /** Every thing in the group, in the order its collection page lists them. */
  things: readonly Thing[];
  /** The group's collection page. */
  allHref: string;
  /** Whether the collection page is the page open now. */
  allActive?: boolean;
  /** The rail family's words for the All row; anything not named stays English. */
  words?: Partial<RailMessages>;
};

const rowOf = (thing: Thing, current: string | null | undefined): RailItem => ({
  href: thing.href,
  label: thing.label,
  icon: thing.party ? <Face name={thing.label} kind={thing.party} hue={thing.hue} hueKey={thing.hueKey} logo={thing.logo} size="rail" /> : thing.icon,
  active: thing.href === current,
  key: false,
});

/** The capped group for `Rail` and every thing as a palette destination for `SuiteKeys`. */
export function thingsGroup({ id, label, plural, things, allHref, allActive = false, words, ...order }: ThingsGroupOptions): { group: RailGroup; destinations: Destination[] } {
  const m = { ...RAIL_MESSAGES, ...words };
  const { shown } = capThings(things, order);
  const all: RailItem = { href: allHref, label: m.allThings(plural, String(things.length)), icon: <Icon name="list" />, active: allActive, key: false };
  return {
    group: { id: id ?? label, label, items: [...shown.map((thing) => rowOf(thing, order.current)), all] },
    destinations: [
      ...things.map((thing): Destination => ({ ...rowOf(thing, order.current), search: [label, ...(thing.search ?? [])] })),
      { ...all, search: [label] },
    ],
  };
}
