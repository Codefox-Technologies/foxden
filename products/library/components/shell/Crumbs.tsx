import Link from "next/link";
import { ChevronIcon } from "@/components/icons";

export type Crumb = { label: string; href?: string };

/**
 * Where a screen sits, as the top bar's breadcrumbs (den canon v9, 4.1): every step before the last a link
 * where it has a page of its own, the last the screen itself. A page draws its own, first in its column, so
 * they are always its own data, never the shell's copy; from 900px up they stand in the top bar's left
 * (styles/den-v9.css). Below it the phone's one bar has room for one step, so the trail is the way back: the step
 * above this screen, in the bar's left where the brand stands on a screen without one (round 3: one bar over a head,
 * never two). A screen that is its own only step (Home, Inbox, Rooms) has no breadcrumbs: its title says it. A crumb goes where it says (`data-preview-off`): it is the way up, not a page to
 * read beside this one in the side panel.
 */
export function Crumbs({ items }: { items: readonly Crumb[] }) {
  if (items.length < 2) return null;
  const up = items.at(-2)!;
  return (
    <nav aria-label="Breadcrumbs" className="lib-topcrumbs" data-preview-off>
      {up.href && (
        <Link className="lib-crumb-back" href={up.href} aria-label={`Back to ${up.label}`}>
          <span className="lib-crumb-back-glyph" aria-hidden>
            <ChevronIcon size={18} />
          </span>
          <span className="lib-crumb-text">{up.label}</span>
        </Link>
      )}
      <ol className="lib-crumbs">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${i}:${c.label}`} aria-current={last ? "page" : undefined}>
              {i > 0 && (
                <span className="lib-crumb-sep" aria-hidden>
                  <ChevronIcon size={14} />
                </span>
              )}
              {c.href && !last ? <Link href={c.href}>{c.label}</Link> : <span className="lib-crumb-text">{c.label}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** A page's place: its space, then each page above it, then itself (or, with `then`, on to a screen of its own). */
export function pageCrumbs(page: { id: string; title: string; space: { name: string; slug: string } }, ancestors: readonly { id: string; title: string }[], then?: readonly Crumb[]): Crumb[] {
  return [
    { label: page.space.name, href: `/s/${page.space.slug}` },
    ...ancestors.map((a) => ({ label: a.title, href: `/p/${a.id}` })),
    { label: page.title, href: `/p/${page.id}` },
    ...(then ?? []),
  ];
}
