import { hueFor, type PersonHue } from "@brand/react/person-hues";

/**
 * From their stable id, never their name; no id, no colour. A face passes the same id as `person`, so the
 * page's PersonHueSurface keeps two people from sharing a colour.
 */
export function personHue(id: string | null | undefined): PersonHue | undefined {
  return id ? hueFor(id) : undefined;
}
