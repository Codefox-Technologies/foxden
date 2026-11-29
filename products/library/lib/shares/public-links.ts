/**
 * `LIBRARY_PUBLIC_LINKS=off` stops anyone making a new way in for people outside the organisation: a share link or
 * an outside address on a page, a room's open or company-domain access, a room's join link. For an install open to
 * the public that must not grow new anonymous surfaces (the public demo suite). Links and rooms that already exist
 * keep serving. Read raw so a unit test needs no configured instance.
 */
export const PUBLIC_LINKS_OFF_WORDS = "Sharing outside the organisation is turned off on this server.";

export function publicLinksOff(source: Record<string, string | undefined> = process.env): boolean {
  return source.LIBRARY_PUBLIC_LINKS?.trim().toLowerCase() === "off";
}
