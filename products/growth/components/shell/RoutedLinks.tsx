"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ComponentProps, type MouseEvent } from "react";

/**
 * The settings menu's links are plain ones, so a press would load the whole app again: this moves
 * between them by the router. Only the menu's own links, since a link in the page may lead to a file or
 * out of the app.
 */
export function RoutedLinks({ ahead = [], onClick, ...props }: ComponentProps<"div"> & { ahead?: readonly string[] }) {
  const router = useRouter();
  const addresses = ahead.join(" ");
  useEffect(() => {
    for (const href of addresses.split(" ").filter(Boolean)) router.prefetch(href);
  }, [addresses, router]);

  const follow = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = (event.target as Element).closest("a.fx-settings-nav-link")?.getAttribute("href");
    if (!href || !ahead.includes(href)) return;
    event.preventDefault();
    router.push(href);
  };
  return <div {...props} onClick={follow} />;
}
