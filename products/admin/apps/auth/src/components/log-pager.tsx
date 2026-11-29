"use client";

import { useRouter } from "next/navigation";
import { CardFooter } from "@brand/react/Card";
import { Pagination } from "@brand/react/Navigation";
import { hrefWith } from "@codefox/shared/list/params";

/**
 * The foot of a log's card: where you are, and the way to newer and older rows (`lib/keyset.ts`). A log is twenty
 * rows a page, so no page of this console grows with what it records. The library's `Pagination` draws it; its
 * links are plain anchors, so this takes the click and asks the router, and the shell stays where it is.
 */
export function LogPager({ path, filters = {}, newer, older, label }: {
  /** The log's page, as the console addresses it. */
  path: string;
  /** The list's own filters, carried from page to page. */
  filters?: Record<string, string | undefined>;
  newer: string | null;
  older: string | null;
  /** What is listed, in the place of a range: a log knows its order, not a row's number. */
  label: string;
}) {
  const router = useRouter();
  if (!newer && !older) return null;
  return (
    <CardFooter>
      <Pagination
        className="flex-1"
        aria-label="Pages of this list"
        from={0}
        to={0}
        label={label}
        words={{ previous: "Newer", next: "Older" }}
        prevHref={newer ? hrefWith(path, { ...filters, after: newer }) : null}
        nextHref={older ? hrefWith(path, { ...filters, before: older }) : null}
        onClick={(event) => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const link = (event.target as Element).closest("a[href]");
          if (!link) return;
          event.preventDefault();
          router.push(link.getAttribute("href")!);
        }}
      />
    </CardFooter>
  );
}
