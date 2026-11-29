"use client";

import { useLayoutEffect } from "react";
import { groundTone } from "@/components/artifacts/frame-messages";

/**
 * The ground a custom room's page stands on, kept by the browser that opened it.
 * A custom room's page reports its ground to the page around it (`library:tone`, only as `rgb(r, g, b)`), and
 * that page keeps it here, under the link's own path. A step of the same link met later (the code on the next visit,
 * a room that has closed) then stands on the same colour, so the way in looks like the room.
 *
 * Only the page's ground takes it, never the card the words stand on, and the one line drawn on the ground itself
 * (the credit) is inked by `groundTone` to hold its contrast. Anything stored that is not a plain colour is ignored.
 */
const key = (at: string) => `library:room-ground:${at}`;

/** Keeps the ground a custom room's page reported, for this link's steps. Storage that is off keeps nothing. */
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
