/**
 * A mention in a comment (design §6.8, §9): the ordinary markdown link `[@Name](mailto:address)`, so it
 * survives export and needs no route of its own. One module for the browser (the composer writes them, a
 * comment draws them) and the server (a write reads them, a notice prints them): no database, no DOM.
 * WS2b's mentions in a page's own text are the same link.
 */

/** A mention as written: `[@Name](mailto:address)`. */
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

/** Everyone a body mentions, each address once, in the order first mentioned. */
export function mentionsIn(body: string): Mentioned[] {
  const seen = new Map<string, Mentioned>();
  for (const m of body.matchAll(MENTION)) {
    const email = m[2]!.toLowerCase();
    if (!seen.has(email)) seen.set(email, { name: m[1]!.trim(), email });
  }
  return [...seen.values()];
}

/** A piece of a body as it is drawn: plain text, or a mention. */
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

/** A body as a person reads it in a notice or a mail: each mention as `@Name`. */
export function readableBody(body: string): string {
  return body.replace(MENTION, (_m, name: string) => `@${name.trim()}`);
}
