/**
 * The server checks a setting against this list, and components/spaces/space-icons.tsx draws each one.
 * Library's own destinations (home, briefcase, settings) are never offered here. Free of the database, so
 * a screen may import it.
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

export const isSpaceIconName = (value: unknown): value is SpaceIconName => typeof value === "string" && (SPACE_ICON_NAMES as readonly string[]).includes(value);
