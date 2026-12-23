"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseList, railKeys } from "@/packages/brand/react/rail-state";
import { safeLocal } from "@/packages/brand/react/storage";
import { preferenceScope, readPending, savePreference } from "./preferences";

/**
 * A favourite is a board pinned in the suite Rail, which owns its pin state and keeps it in this browser's
 * storage: a star elsewhere presses the rail's own pin button. The person's list is kept on the server
 * (preference `favourites`, board keys in the order starred), written to that storage before the rail reads it
 * and saved back on every change.
 */
const legacy = railKeys("sechura:sidebar");
export const railStorage = (who: string) => `sechura:sidebar:${who}`;
const pinsKey = () => railKeys(railStorage(preferenceScope())).pinned;
const EVENT = "sechura:favourites";

export const boardHref = (key: string) => `/b/${key}`;
const keyOf = (href: string) => (href.startsWith("/b/") ? decodeURIComponent(href.slice(3)) : null);

export function readFavourites(): string[] {
  return parseList(safeLocal.get(pinsKey()));
}

export function toggleFavourite(href: string): void {
  const pin = document.querySelector<HTMLButtonElement>(`aside.fx-rail .fx-rail-row:has(> a[href="${href.replace(/["\\]/g, "\\$&")}"]) .fx-rail-pin`);
  if (pin) pin.click();
  else {
    const list = readFavourites();
    safeLocal.set(pinsKey(), JSON.stringify(list.includes(href) ? list.filter((x) => x !== href) : [...list, href]));
  }
  // After the rail's own update has rendered and written its storage.
  setTimeout(() => window.dispatchEvent(new Event(EVENT)), 0);
}

/**
 * The brand Rail can't be told two words: its pin is named for a pin, but here it is the favourite star, and
 * it titles a row only when folded to icons, so a name cut short gets its full name as a tooltip.
 */
export function useRailWords(): void {
  useEffect(() => {
    const rail = document.querySelector("aside.fx-rail");
    if (!rail) return;
    const words = () => {
      const folded = rail.classList.contains("fx-rail-collapsed");
      for (const link of rail.querySelectorAll<HTMLAnchorElement>(".fx-rail-link")) {
        const label = link.querySelector<HTMLElement>(".fx-rail-label");
        if (!label || folded) continue;
        const cut = label.scrollWidth > label.clientWidth;
        if (cut && link.title !== label.textContent) link.title = label.textContent ?? "";
        else if (!cut && link.hasAttribute("title")) link.removeAttribute("title");
      }
      for (const pin of rail.querySelectorAll<HTMLButtonElement>(".fx-rail-pin")) {
        const name = pin.parentElement?.querySelector(".fx-rail-label")?.textContent ?? "";
        const on = pin.getAttribute("aria-pressed") === "true";
        // One name, with the state in aria-pressed: a name that began "Add Jobs..." also answered to "Add job" for a
        // voice user.
        const label = `Favourite ${name}`;
        const title = on ? "Remove from favourites" : "Add to favourites";
        if (pin.getAttribute("aria-label") !== label) pin.setAttribute("aria-label", label);
        if (pin.title !== title) pin.title = title;
      }
    };
    words();
    const watch = new MutationObserver(words);
    watch.observe(rail, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed", "aria-label", "title", "class"] });
    // A drag of the rail's edge changes which names are cut.
    const size = new ResizeObserver(words);
    size.observe(rail);
    return () => { watch.disconnect(); size.disconnect(); };
  }, []);
}

/**
 * `server`: board keys, or undefined if the person never had any. A layout effect, so it runs before the rail
 * reads its storage.
 */
export function useFavouritesSync(server: readonly string[] | undefined): void {
  const saved = useRef<string | null>(null);
  const who = preferenceScope();
  useLayoutEffect(() => {
    const keys = railKeys(railStorage(who));
    // Keep the old rail geometry. Only the first account can claim unscoped legacy pins.
    for (const k of ["collapsed", "width", "closed"] as const) {
      const old = safeLocal.get(legacy[k]);
      if (old !== null && safeLocal.get(keys[k]) === null) safeLocal.set(keys[k], old);
    }
    const pins = safeLocal.get(legacy.pinned);
    if (pins !== null) {
      if (server === undefined && safeLocal.get(keys.pinned) === null) safeLocal.set(keys.pinned, pins);
      safeLocal.remove(legacy.pinned);
    }
    // A change this browser made that the server may not have yet (a star, then a reload) wins, and is sent again.
    const unsent = readPending<string[]>("favourites", server);
    if (unsent) {
      safeLocal.set(pinsKey(), JSON.stringify(unsent.map(boardHref)));
      saved.current = null;
      return;
    }
    if (server !== undefined) {
      const hrefs = server.map(boardHref);
      safeLocal.set(pinsKey(), JSON.stringify(hrefs));
      saved.current = JSON.stringify(hrefs);
      return;
    }
    // Never stored: this browser's pins (if any) are handed over, below, as the first change.
    saved.current = JSON.stringify([]);
  }, [who]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const push = () => {
      const now = readFavourites();
      const json = JSON.stringify(now);
      if (json === saved.current) return;
      saved.current = json;
      void savePreference("favourites", now.map(keyOf).filter((k): k is string => !!k));
    };
    push();
    const onClick = (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.(".fx-rail-pin")) setTimeout(push, 0); };
    window.addEventListener(EVENT, push);
    document.addEventListener("click", onClick);
    return () => { window.removeEventListener(EVENT, push); document.removeEventListener("click", onClick); };
  }, []);
}

/** The favourite hrefs, kept current as pins change in the rail, a header star, or another tab. `initial`: the server's, for the first render. */
export function useFavourites(initial?: readonly string[]): string[] {
  const [list, setList] = useState<string[]>(() => (initial ? initial.map(boardHref) : []));
  useEffect(() => {
    const read = () => setList((cur) => {
      const next = readFavourites();
      return cur.length === next.length && cur.every((x, i) => x === next[i]) ? cur : next;
    });
    read();
    const onClick = (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.(".fx-rail-pin")) setTimeout(read, 0); };
    window.addEventListener(EVENT, read);
    window.addEventListener("storage", read);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener(EVENT, read);
      window.removeEventListener("storage", read);
      document.removeEventListener("click", onClick);
    };
  }, []);
  return list;
}
