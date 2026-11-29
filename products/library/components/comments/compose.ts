/**
 * What the composer shows and what it stores: a person reads `@Ada Lovelace` while writing, and the comment
 * keeps `[@Ada Lovelace](mailto:ada@…)` (lib/comments/mentions.ts). Pure, so both directions are tested.
 */
import { bodyParts, mentionLink, type Mentioned } from "@/lib/comments/mentions";

/** A stored body as the composer shows it, with the people it mentions. */
export function toDraft(body: string): { text: string; mentioned: Mentioned[] } {
  const mentioned: Mentioned[] = [];
  const text = bodyParts(body)
    .map((part) => {
      if (!("mention" in part)) return part.text;
      if (!mentioned.some((m) => m.email === part.mention.email)) mentioned.push(part.mention);
      return `@${part.mention.name}`;
    })
    .join("");
  return { text, mentioned };
}

/**
 * The text as stored: each `@Name` of someone picked becomes their link. Longer names go first, and each is
 * held aside as it is found, so "@Ada" never takes the start of "@Ada Lovelace". A mention typed over is
 * just text.
 */
export function toBody(text: string, mentioned: readonly Mentioned[]): string {
  const people = [...new Map(mentioned.map((m) => [m.email, m])).values()].sort((a, b) => b.name.length - a.name.length);
  let out = text.replace(/\u0000/g, "");
  people.forEach((p, i) => {
    out = out.split(`@${p.name}`).join(`\u0000${i}\u0000`);
  });
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => mentionLink(people[Number(i)]!));
}
