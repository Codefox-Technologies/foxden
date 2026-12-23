/** Names an agent got nearly right. Pure. */
import { editDistance } from "../text/edit-distance.ts";

/** `ownerId`, `owner_id` and `OWNER_ID` are one name. */
export const fold = (name: string): string => name.toLowerCase().replace(/_/g, "");

/** The nearest of `names` to what was said, closest first; none when nothing is near. `alias` is another word for a name. */
export function nearest(said: string, names: readonly string[], alias: (name: string) => string | undefined = () => undefined, count = 3): string[] {
  const wanted = fold(said.slice(0, 64));
  const words = said.toLowerCase().slice(0, 64).split(/[_.\s]+/).filter((w) => w.length > 2);
  const reach = Math.max(1, Math.floor(wanted.length / 3));
  return names
    .map((name) => {
      if (fold(alias(name) ?? "").replace(/[^a-z0-9]/g, "") === wanted) return { name, score: 0 };
      const own = fold(name);
      const edits = editDistance(wanted, own, reach);
      const shared = words.filter((w) => own.includes(w)).length;
      return { name, score: edits <= reach ? edits : own.includes(wanted) || (own.length > 2 && wanted.includes(own)) ? 10 : shared ? 20 - shared : Infinity };
    })
    .filter((n) => n.score < Infinity)
    .sort((a, b) => a.score - b.score || a.name.length - b.name.length)
    .slice(0, count)
    .map((n) => n.name);
}
