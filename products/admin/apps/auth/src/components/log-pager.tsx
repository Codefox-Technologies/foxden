"use client";

import { useRouter } from "next/navigation";
import { CardFooter } from "@brand/react/Card";
import { Pagination } from "@brand/react/Navigation";
import { hrefWith } from "@codefox/shared/list/params";

/** The library's `Pagination` draws plain anchors, so this takes the click and asks the router. */
export function LogPager({ path, filters = {}, newer, older, label }: {
  path: string;
  filters?: Record<string, string | undefined>;
  newer: string | null;
  older: string | null;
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
