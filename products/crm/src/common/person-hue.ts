import { hueFor, type PersonHue } from "@brand/react/person-hues";

/** A person's colour (den canon v9, 7.9): their stored hue once Fennec stores one; until then the
 *  library's default for their stable id, never their name. No id (a typed-in name, an email only): none.
 *  A face passes the same id as `person`, so the page's PersonHueSurface (the CRM layout) keeps two
 *  people on one page from sharing a colour. */
export function personHue(id: string | null | undefined): PersonHue | undefined {
  return id ? hueFor(id) : undefined;
}
