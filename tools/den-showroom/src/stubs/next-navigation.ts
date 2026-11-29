import { useSyncExternalStore } from "react";

/**
 * `next/navigation` for the showroom: the path lives in the hash
 * (`#/components/tiles`), so a page reload keeps the section and no server
 * route is needed.
 */
export function currentPath(): string {
  return location.hash.replace(/^#/, "") || "/overview";
}

function subscribe(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function usePathname(): string {
  return useSyncExternalStore(subscribe, currentPath, () => "/");
}

export function navigate(href: string): void {
  location.hash = href;
}

export function useRouter() {
  return { push: navigate, replace: navigate, back: () => history.back(), refresh: () => {} };
}

/** The showroom has no query string of its own: the section is the whole address. */
export function useSearchParams(): URLSearchParams {
  return new URLSearchParams();
}
