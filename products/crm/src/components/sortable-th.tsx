"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { Th } from "@/components/ui";

/**
 * Keeps every other query param. The server whitelists `sortKey` (see resolveSort), so an unknown key just
 * falls back.
 */
export function SortableTh({
  sortKey,
  children,
  className,
  defaultSort = "createdAt",
  defaultDir = "desc",
  menu,
  style,
}: {
  sortKey: string;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  menu?: ReactNode;
  defaultSort?: string;
  /** The direction an unsorted URL means: it must match the repository's own fallback. */
  defaultDir?: "asc" | "desc";
}) {
  const pathname = usePathname();
  const params = useSearchParams();

  const activeSort = params.get("sort") ?? defaultSort;
  // Match the repository fallback: a missing or invalid dir is the column's own default, desc unless the
  // caller says otherwise.
  const raw = params.get("dir");
  const activeDir: "asc" | "desc" = raw === "asc" ? "asc" : raw === "desc" ? "desc" : defaultDir;
  const isActive = activeSort === sortKey;
  const nextDir = isActive && activeDir === "asc" ? "desc" : "asc";

  const next = new URLSearchParams(params.toString());
  next.set("sort", sortKey);
  next.set("dir", nextDir);
  next.delete("page");

  return (
    <Th className={className} style={style} menu={menu} aria-sort={isActive ? (activeDir === "asc" ? "ascending" : "descending") : "none"}>
      <Link
        href={`${pathname}?${next.toString()}`}
        scroll={false}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {children}
        <span aria-hidden className="sort-mark">
          {isActive ? (activeDir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </Link>
    </Th>
  );
}
export function SortLink({ sortKey, children, defaultSort = "createdAt", defaultDir = "desc" }: {
  sortKey: string;
  children: ReactNode;
  defaultSort?: string;
  defaultDir?: "asc" | "desc";
}) {
  const pathname = usePathname();
  const params = useSearchParams();

  const activeSort = params.get("sort") ?? defaultSort;
  // Match the repository fallback: a missing or invalid dir is the column's own default, desc unless the
  // caller says otherwise.
  const raw = params.get("dir");
  const activeDir: "asc" | "desc" = raw === "asc" ? "asc" : raw === "desc" ? "desc" : defaultDir;
  const isActive = activeSort === sortKey;
  const nextDir = isActive && activeDir === "asc" ? "desc" : "asc";

  const next = new URLSearchParams(params.toString());
  next.set("sort", sortKey);
  next.set("dir", nextDir);
  next.delete("page");

  return (
      <Link
        href={`${pathname}?${next.toString()}`}
        scroll={false}
        aria-label={`${typeof children === "string" ? children : sortKey}: sort ${nextDir === "asc" ? "ascending" : "descending"}`}
        title={isActive ? `Sorted ${activeDir === "asc" ? "ascending" : "descending"}` : undefined}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {children}
        <span aria-hidden className="sort-mark">{isActive ? (activeDir === "asc" ? "▲" : "▼") : "↕"}</span>
      </Link>
  );
}
