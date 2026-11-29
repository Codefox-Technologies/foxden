import Link from "next/link";
import type { Backlink } from "@/lib/links/queries";
import { Chip } from "@/packages/brand/react/controls";

/**
 * "Linked from" (§7.3): each page that links here, once, with the sentence each of its links sits in
 * and the heading above it, so a reader sees why before opening it. Typed links show their type.
 * Already filtered to pages the reader can open.
 */
export function LinkedFrom({ links, spaceId }: { links: Backlink[]; spaceId: string }) {
  const pages = new Map<string, { from: Backlink["from"]; links: Backlink[] }>();
  for (const l of links) pages.set(l.from.id, { from: l.from, links: [...(pages.get(l.from.id)?.links ?? []), l] });
  if (!pages.size) return <p className="lib-note">No page links here yet.</p>;
  return (
    <ul className="lib-backlinks">
      {[...pages.values()].map(({ from, links }) => (
        <li key={from.id}>
          <div className="lib-row">
            <Link href={`/p/${from.id}`}>{from.title}</Link>
            {from.space.id !== spaceId && <span className="lib-meta">{from.space.name}</span>}
          </div>
          {links.map((l, i) => (
            <p key={i} className="lib-context">
              {l.type && <Chip tone="quiet">{l.type}</Chip>} {l.context}
              {l.heading && <span className="lib-meta"> · under {l.heading}</span>}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}
