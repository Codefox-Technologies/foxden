"use client";

import { useId } from "react";
import { Avatar, type AvatarSize } from "./Avatar";
import { cx } from "./cx";
import { useLocale } from "./locale";
import type { PersonHue } from "./person-hues";

/** Past this many places a row of faces is a crowd nobody reads, so only the count is drawn. */
const MOST_PLACES = 40;

/**
 * Who has come so far, and how many places are left: every person as their own photo or initials, then one open
 * ring for each place still free up to `goal`, under the count in words ("14 of 20 are coming, 6 free"). Without a
 * goal it shows only the people. Past forty places the count stands alone.
 *
 * Its own part rather than a mode of AvatarStack: a stack folds many people into the width of one name and hides
 * the rest behind `+N`, and this does the opposite. Nobody is folded away, nothing overlaps, and an empty place is
 * worth as much as a face. A place is only ever a ring, never a drawn face: people counted in `total` but not passed
 * are a `+N`. To a screen reader it is the sentence, then the list of names.
 */
export function PeoplePlaces({ people, goal, total, said, size = "md", className }: {
  /** The people, in display order. */
  people: readonly {
    /** Display name used for initials, the hover label and the list a screen reader reads. */
    name: string;
    /** Photo URL; a missing or failed image falls back to initials. */
    image?: string | null;
    /** Stored person hue resolved for this surface. */
    hue?: PersonHue;
    /** The person's stable id, joining a `PersonHueSurface` (see `Avatar`). */
    person?: string | null;
  }[];
  /** How many are wanted. Each place not taken yet is drawn as an open ring. */
  goal?: number;
  /** How many people there are when `people` holds only some of them; defaults to the length of `people`. */
  total?: number;
  /** Words after the count, completing the sentence: "are coming". */
  said?: string;
  /** Size of every face and place; defaults to "md". */
  size?: AvatarSize;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
}) {
  const { locale, messages } = useLocale();
  const m = messages.people;
  const id = useId();
  const number = (n: number) => n.toLocaleString(locale);
  const count = Math.max(total ?? 0, people.length);
  const free = goal == null ? 0 : Math.max(0, goal - count);
  const over = goal == null ? 0 : Math.max(0, count - goal);
  const unnamed = count - people.length;
  const rest = goal == null ? null : over ? m.overGoal(over, number(over)) : free ? m.placesFree(free, number(free)) : m.noPlacesFree;
  const row = count + free <= MOST_PLACES && count + free > 0;
  return (
    <div className={cx("fx-places", className)}>
      <p className="fx-places-said" id={id}>
        <b>{goal == null ? m.peopleCount(count, number(count)) : m.ofGoal(number(count), number(goal))}</b>
        {said && count + (goal ?? 0) > 0 ? ` ${said}` : null}
        {rest != null && <><span className="fx-sr-only">{m.separator}</span> <span className="fx-places-rest">{rest}</span></>}
      </p>
      {row && (
        <ul className="fx-places-row" role="list" aria-labelledby={id}>
          {people.map((p, i) => (
            <li key={p.person ?? `${p.name}-${i}`}><Avatar name={p.name} image={p.image} size={size} label={p.name} hue={p.hue} person={p.person} /></li>
          ))}
          {unnamed > 0 && <li><span className={cx("fx-avatar", `fx-avatar-${size}`, "fx-avatar-more")} role="img" aria-label={m.morePeople(number(unnamed))}>+{unnamed}</span></li>}
          {Array.from({ length: free }, (_, i) => <li key={`free-${i}`} aria-hidden="true"><span className={cx("fx-avatar", `fx-avatar-${size}`, "fx-places-free")} /></li>)}
        </ul>
      )}
    </div>
  );
}
