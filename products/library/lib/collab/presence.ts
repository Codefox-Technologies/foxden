import { hueFor, type PersonHue } from "@/packages/brand/react/person-hues";

/**
 * Who a person is in a page's presence (design §6.2): the name their caret and avatar carry, their id, and
 * the hue the caret wears. The collab service stamps it on every presence message from the person the
 * connection's token names (collab/room.ts), readers included, so what a browser claims for itself
 * never reaches anyone else.
 *
 * The hue is the person's stored hue (den canon v9, 7.9: `hueFor` their id, as every other screen draws
 * them), so a caret and the face in the presence stack match. It replaced the accent rotation (`toneOf`
 * on the name), which canon 5.11 retired.
 */
export interface PresenceUser {
  name: string;
  id: string;
  hue: PersonHue;
}

export function presenceUser(name: string, id: string): PresenceUser {
  return { name, id, hue: hueFor(id) };
}

/**
 * One presence state as the service passes it on: the client's own fields (its caret and selection),
 * with `user` replaced by `user`. A removal (`null`) stays one.
 */
export function stampPresence(state: unknown, user: PresenceUser): unknown {
  if (state === null) return null;
  const own = typeof state === "object" && !Array.isArray(state) ? (state as Record<string, unknown>) : {};
  return { ...own, user };
}
