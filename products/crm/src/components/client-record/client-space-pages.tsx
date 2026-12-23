import { Suspense } from "react";
import { getLocale } from "next-intl/server";
import { timeAgo } from "@/components/ui";
import type { ClientShelf } from "@/modules/library/shelf";
import { AppRecord } from "@brand/react/OtherApp";

/**
 * As the person looking may open them there. Behind its own boundary, so a slow Library never holds the
 * record.
 */
export function ClientSpacePages({ shelf }: { shelf: Promise<ClientShelf> }) {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Reading the client space.</p>}>
      <Pages shelf={shelf} />
    </Suspense>
  );
}

async function Pages({ shelf }: { shelf: Promise<ClientShelf> }) {
  const [held, locale] = await Promise.all([shelf, getLocale()]);
  if (held.state === "off") return null;
  const says =
    held.state === "silent"
      ? "Documents did not answer just now, so what is in the client space is not shown."
      : held.state === "none"
        ? "You do not have Documents, so what is in the client space is not shown."
        : !held.space
          ? "This client has no space in Documents that you can open."
          : held.space.total === 0
            ? "The client space has no documents yet."
            : null;
  if (says) return <p className="text-sm text-muted-foreground">{says}</p>;
  const { pages, total, url } = (held as Extract<ClientShelf, { state: "found" }>).space!;
  return (
    <section aria-label="In the client space">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">In the client space</h3>
      <ul className="divide-y divide-border/60">
        {pages.map((p) => (
          <li key={p.id} className="py-2">
            <AppRecord app="library" size="sm" place={false} name={p.title} detail={timeAgo(new Date(p.changedAt), locale)} href={p.url} target="_self" />
          </li>
        ))}
      </ul>
      {total > pages.length ? (
        <a href={url} rel="noopener" className="mt-1.5 inline-block text-xs font-medium text-foreground underline underline-offset-2">
          All {total} in the client space
        </a>
      ) : null}
    </section>
  );
}
