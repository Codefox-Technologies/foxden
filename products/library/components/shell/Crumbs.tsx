import Link from "next/link";
import { ChevronIcon } from "@/components/icons";

export type Crumb = { label: string; href?: string };

/**
 * Each page draws its own, never the shell, so they are always its own data. From 900px up they stand in
 * the top bar (styles/den-v9.css); on a phone only the step above is shown, as the way back. A screen that
 * is its own only step has none. `data-preview-off`: a crumb is the way up, not a page to read in the side
 * panel.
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

export function pageCrumbs(page: { id: string; title: string; space: { name: string; slug: string } }, ancestors: readonly { id: string; title: string }[], then?: readonly Crumb[]): Crumb[] {
  return [
    { label: page.space.name, href: `/s/${page.space.slug}` },
    ...ancestors.map((a) => ({ label: a.title, href: `/p/${a.id}` })),
    { label: page.title, href: `/p/${page.id}` },
    ...(then ?? []),
  ];
}
