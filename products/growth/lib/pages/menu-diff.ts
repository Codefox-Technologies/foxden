import type { SiteMenuItem } from "@/lib/db/schema";

/** Client-safe. */
export function menuChanges(before: readonly SiteMenuItem[], after: readonly SiteMenuItem[]): string[] {
  const key = (i: SiteMenuItem) => (i.kind === "page" ? `page:${i.pageId}` : `link:${i.href}`);
  const was = new Map(before.map((i) => [key(i), i]));
  const now = new Map(after.map((i) => [key(i), i]));
  const out: string[] = [];
  for (const i of after) {
    const old = was.get(key(i));
    if (!old) out.push(`${i.label} added`);
    else if (old.label !== i.label) out.push(`${old.label} renamed ${i.label}`);
  }
  for (const i of before) if (!now.has(key(i))) out.push(`${i.label} taken out`);
  const order = (list: readonly SiteMenuItem[], other: Map<string, SiteMenuItem>) => list.map(key).filter((k) => other.has(k)).join(",");
  if (order(before, now) !== order(after, was)) out.push("The order changed");
  if (after.length === 0 && before.length) out.push("The menu comes off every page");
  return out;
}
