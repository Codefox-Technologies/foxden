import { hueFor, type PersonHue } from "@/packages/brand/react/person-hues";

/**
 * Stamped by the collab service on every presence message from the person the connection's token names,
 * readers included, so what a browser claims for itself never reaches anyone else.
 */
export interface PresenceUser {
  name: string;
  id: string;
  hue: PersonHue;
}

export function presenceUser(name: string, id: string): PresenceUser {
  return { name, id, hue: hueFor(id) };
}

/** The client's own fields (its caret and selection), with `user` replaced. A removal (`null`) stays one. */
export function stampPresence(state: unknown, user: PresenceUser): unknown {
  if (state === null) return null;
  const own = typeof state === "object" && !Array.isArray(state) ? (state as Record<string, unknown>) : {};
  return { ...own, user };
}
