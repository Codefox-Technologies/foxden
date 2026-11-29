/**
 * Person colours (den canon v9, 7.9): five hues for people and companies
 * only, never a product's accent and never a status.
 *
 * A person's hue is stored on their record, once, so it is the same in
 * every product. `hueFor` is the default a record takes when nothing is
 * stored yet: a hash of a stable id (an email, a user id; never a display
 * name, which changes), FNV-1a over the id, its high bits picking the hue,
 * as the lab measured it.
 *
 * On one surface no two people share a hue. `resolvePersonHues` takes the
 * surface's people in order of prominence: each keeps their stored hue
 * unless someone earlier holds it or its near twin (green and jade, the
 * closest pair), then takes the first free hue. With six people and five
 * hues one pair must share, and it is the least prominent. Colour repeats
 * identity and never carries it alone: initials and names do.
 *
 * Headless, so Node's tests import it and every product resolves the same way.
 */

export const PERSON_HUES = ["azure", "jade", "rose", "bronze", "green"] as const;
export type PersonHue = (typeof PERSON_HUES)[number];

/** Pairs too close to sit side by side on one surface (dE00 14.3). */
const TWIN: Partial<Record<PersonHue, PersonHue>> = { green: "jade", jade: "green" };

export function isPersonHue(value: unknown): value is PersonHue {
  return typeof value === "string" && (PERSON_HUES as readonly string[]).includes(value);
}

/** The default stored hue for a stable id: FNV-1a (32 bit), its high bits. */
export function hueFor(id: string): PersonHue {
  const s = id.trim().toLowerCase();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return PERSON_HUES[(h >>> 18) % PERSON_HUES.length]!;
}

export type SurfacePerson = {
  /** A stable id: the record's id or email. */
  id: string;
  /** The hue stored on the record; unset falls back to `hueFor(id)`. */
  hue?: PersonHue | null;
};

/** Why a person wears the hue they do on this surface. */
export type HueReason = "kept" | "taken" | "twin" | "shared";

export type ResolvedHue = { id: string; stored: PersonHue; hue: PersonHue; reason: HueReason };

/**
 * Each person's hue on one surface, in the order given (most prominent
 * first). A person listed twice keeps the hue they got the first time.
 */
export function resolvePersonHues(people: readonly SurfacePerson[]): ResolvedHue[] {
  const used = new Set<PersonHue>();
  const seen = new Map<string, ResolvedHue>();
  const free = (h: PersonHue) => !used.has(h) && !(TWIN[h] && used.has(TWIN[h]!));
  return people.map(({ id, hue }) => {
    const again = seen.get(id);
    if (again) return again;
    const stored = isPersonHue(hue) ? hue : hueFor(id);
    let chosen = stored;
    let reason: HueReason = "kept";
    if (!free(stored)) {
      const next = PERSON_HUES.find(free) ?? PERSON_HUES.find((h) => !used.has(h));
      if (next) {
        chosen = next;
        reason = used.has(stored) ? "taken" : "twin";
      } else reason = "shared";
    }
    used.add(chosen);
    const resolved: ResolvedHue = { id, stored, hue: chosen, reason };
    seen.set(id, resolved);
    return resolved;
  });
}

/** The same, as a lookup: id to hue. */
export function personHueMap(people: readonly SurfacePerson[]): Map<string, PersonHue> {
  return new Map(resolvePersonHues(people).map((r) => [r.id, r.hue]));
}

/** One face on a surface as the page draws it: whose it is, and the hue their record stores, if any. */
export type SurfaceFace = { person: string; stored?: string | null };

/**
 * The hue each face on a surface wears, in the order they are drawn (top to bottom, the order of
 * prominence on a page), so no two people on one surface share a hue (canon 7.9). The same person
 * drawn twice wears the same hue twice. `PersonHueSurface` runs it over the faces a page draws.
 */
export function surfaceHues(faces: readonly SurfaceFace[]): PersonHue[] {
  const byId = personHueMap(faces.map(({ person, stored }) => ({ id: person, hue: isPersonHue(stored) ? stored : null })));
  return faces.map(({ person }) => byId.get(person)!);
}
