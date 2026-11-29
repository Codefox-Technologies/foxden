import type { ReactNode } from "react";
import { Icon } from "@/packages/brand/react/icons";
import { isSpaceIconName, type SpaceIconName } from "@/lib/spaces/icon-names";

/**
 * The drawing for each icon a space or a space type may wear (`SPACE_ICON_NAMES`, lib/spaces/icon-names.ts), on the
 * kit's one icon set where it has the mark and in its geometry where it does not (a 24 grid, 1.75 stroke, round caps
 * and joins). Library's own destinations (Home, Graph, Rooms, Settings) keep their fixed icons and are never here, so
 * a space can never look like one of them. `space-icons.test.tsx` holds the two lists to each other.
 */

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

/** Lucide's folder-kanban: a project's folder, its work in columns. */
const Project = ({ size }: { size: number }) => (
  <svg {...svg} width={size} height={size}>
    <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    <path d="M8 10v4M12 10v2M16 10v6" />
  </svg>
);
/** Lucide's map-pin-house: a place, and the house on it. */
const Property = ({ size }: { size: number }) => (
  <svg {...svg} width={size} height={size}>
    <path d="M15 22a1 1 0 0 1-1-1v-4a1 1 0 0 1 .445-.832l3-2a1 1 0 0 1 1.11 0l3 2A1 1 0 0 1 22 17v4a1 1 0 0 1-1 1z" />
    <path d="M18 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 .601.2" />
    <path d="M18 22v-3" />
    <circle cx="10" cy="10" r="3" />
  </svg>
);
/** Lucide's network: a department, and the teams under it. */
const Department = ({ size }: { size: number }) => (
  <svg {...svg} width={size} height={size}>
    <rect x="16" y="16" width="6" height="6" rx="1" />
    <rect x="2" y="16" width="6" height="6" rx="1" />
    <rect x="9" y="2" width="6" height="6" rx="1" />
    <path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8" />
  </svg>
);

export const SPACE_ICONS: Readonly<Record<SpaceIconName, (size: number) => ReactNode>> = {
  shelf: (size) => <Icon name="library" size={size} />,
  building: (size) => <Icon name="building-2" size={size} />,
  people: (size) => <Icon name="users" size={size} />,
  person: (size) => <Icon name="user-round" size={size} />,
  bookmark: (size) => <Icon name="bookmark" size={size} />,
  star: (size) => <Icon name="star" size={size} />,
  folder: (size) => <Icon name="folder" size={size} />,
  branch: (size) => <Icon name="git-branch" size={size} />,
  matter: (size) => <Icon name="scale" size={size} />,
  project: (size) => <Project size={size} />,
  property: (size) => <Property size={size} />,
  department: (size) => <Department size={size} />,
};

/** Each icon's name in the picker, for its tooltip and a screen reader. */
export const SPACE_ICON_WORDS: Readonly<Record<SpaceIconName, string>> = {
  shelf: "Shelf",
  building: "Building",
  people: "People",
  person: "Person",
  bookmark: "Bookmark",
  star: "Star",
  folder: "Folder",
  branch: "Branch",
  matter: "Scales",
  project: "Project",
  property: "Property",
  department: "Department",
};

/** A space icon by name; an unknown name (a setting from a later version) draws the shelf. */
export function SpaceIconGlyph({ name, size = 18 }: { name: string; size?: number }) {
  return <>{SPACE_ICONS[isSpaceIconName(name) ? name : "shelf"](size)}</>;
}
