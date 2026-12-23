/**
 * An ordinary markdown link, `[@Name](mailto:address)`, so it survives export. Used by the browser and the
 * server: no database, no DOM.
 */

const MENTION = /\[@([^\]\n]{1,120})\]\(mailto:([^()\s<>]{3,320})\)/g;

export interface Mentioned {
  name: string;
  email: string;
}

/** The link a mention is stored as. A name never holds the brackets the link is made of. */
export function mentionLink(person: Mentioned): string {
  const name = person.name.replace(/[[\]\n]/g, " ").trim().slice(0, 120) || person.email;
  return `[@${name}](mailto:${person.email.toLowerCase()})`;
}

export function mentionsIn(body: string): Mentioned[] {
  const seen = new Map<string, Mentioned>();
  for (const m of body.matchAll(MENTION)) {
    const email = m[2]!.toLowerCase();
    if (!seen.has(email)) seen.set(email, { name: m[1]!.trim(), email });
  }
  return [...seen.values()];
}

export type BodyPart = { text: string } | { mention: Mentioned };

/** A body split into its text and its mentions, for drawing a comment without reading its markdown as HTML. */
export function bodyParts(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  let last = 0;
  for (const m of body.matchAll(MENTION)) {
    if (m.index! > last) parts.push({ text: body.slice(last, m.index) });
    parts.push({ mention: { name: m[1]!.trim(), email: m[2]!.toLowerCase() } });
    last = m.index! + m[0].length;
  }
  if (last < body.length) parts.push({ text: body.slice(last) });
  return parts;
}

export function readableBody(body: string): string {
  return body.replace(MENTION, (_m, name: string) => `@${name.trim()}`);
}
