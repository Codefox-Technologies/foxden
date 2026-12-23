"use client";

import { useLayoutEffect } from "react";
import { groundTone } from "@/components/artifacts/frame-messages";

/**
 * The ground a custom room's page reported (`library:tone`, only as `rgb(r, g, b)`), kept in this browser
 * under the link's own path, so a later step on the way in stands on the same colour. Only the page's
 * ground takes it, and the credit on it is inked by `groundTone` to hold its contrast. Anything stored
 * that is not a plain colour is ignored.
 */
const key = (at: string) => `library:room-ground:${at}`;

export function rememberGround(at: string, ground: string): void {
  if (!groundTone(ground)) return;
  try {
    window.localStorage.setItem(key(at), ground);
  } catch {}
}

export function DoorGround({ at }: { at: string }) {
  useLayoutEffect(() => {
    let ground: string | null = null;
    try {
      ground = window.localStorage.getItem(key(at));
    } catch {}
    const tone = ground ? groundTone(ground) : null;
    const page = document.querySelector<HTMLElement>("[data-room-door]");
    if (!ground || !tone || !page) return;
    page.style.setProperty("--door-ground", ground);
    page.dataset.tone = tone;
  }, [at]);
  return null;
}
