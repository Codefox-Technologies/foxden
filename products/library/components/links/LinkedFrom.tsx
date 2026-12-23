import Link from "next/link";
import type { Backlink } from "@/lib/links/queries";
import { linkWords } from "@/lib/pages/properties";
import { Chip } from "@/packages/brand/react/controls";

/** Already filtered to pages the reader can open. */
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
          {links.filter((l) => l.context || l.type || l.heading).map((l, i) => (
            <p key={i} className="lib-context">
              {l.type && <Chip tone="quiet">{l.type}</Chip>} {linkWords(l.context)}
              {l.heading && <span className="lib-meta">{l.context ? " · under " : "Under "}{l.heading}</span>}
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}
