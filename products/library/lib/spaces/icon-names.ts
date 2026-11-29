/**
 * The icons a space or a space type may wear (0043), by name: the server checks a setting against this list, and
 * `components/spaces/space-icons.tsx` draws each one. Library's own destinations (Home, Graph, Rooms, Settings) keep
 * their fixed icons (home, graph, briefcase, settings) and are never offered here. `person` is a personal space's, `branch` a mirrored one's, and
 * `shelf` the default for a new type and its spaces.
 *
 * Headless and free of the database, so a screen and a test import it alike.
 */
export const SPACE_ICON_NAMES = [
  "shelf",
  "building",
  "people",
  "person",
  "bookmark",
  "star",
  "folder",
  "branch",
  "matter",
  "project",
  "property",
  "department",
] as const;
export type SpaceIconName = (typeof SPACE_ICON_NAMES)[number];

/** The icon a type or a space takes when nobody chose one. */
export const DEFAULT_SPACE_ICON: SpaceIconName = "shelf";

/** Library's own destinations' icons, never a space's (the owner's ruling 8). */
export const DESTINATION_ICONS = ["home", "graph", "briefcase", "settings"] as const;

export const isSpaceIconName = (value: unknown): value is SpaceIconName => typeof value === "string" && (SPACE_ICON_NAMES as readonly string[]).includes(value);
