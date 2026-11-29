"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { desktopNoticesWanted, openDesktopNotice } from "@/packages/brand/react/desktop-notifications";
import { callerText, type Offer } from "./OfferBand";

/** What a waiting offer's desktop notice says: who is calling, as the band names them (Fennec's one contact, the number), and the line. */
export function offerNotice(offer: Offer): { title: string; body: string } {
  if (offer.consult) return { title: "Colleague asking", body: `${offer.consult.fromName} wants to talk to you about a caller` };
  const people = offer.contact?.people ?? [], number = callerText(offer, "A caller");
  const who = people.length === 1 ? `${people[0].name}${people[0].company ? ` (${people[0].company})` : ""}, ${number}` : number;
  return { title: "Incoming call", body: `${who} called your ${offer.numberLabel ? `${offer.numberLabel} line` : "line"}` };
}

const away = () => document.hidden || !document.hasFocus();

/**
 * A waiting caller, for an agent who is not looking at the console (Bastian: "a pop up that gets your
 * attention so if headphones aren't on your head you may still see it coming in"). `offers` are the ones ringing.
 * - A desktop notice for each offer that arrives while the tab is hidden or the window is not focused: one per
 *   interaction (its `tag`, so a repeat replaces rather than stacks), held on screen until clicked where the system
 *   allows (`requireInteraction`), and closed as soon as the offer goes — accepted, declined, the caller hung up. A
 *   click brings the window forward on the console. The permission and the per-browser choice are the suite's
 *   (`desktop-notifications.ts`: the Desktop row in the bell's settings turns them off here too).
 * - The tab's title alternates with "Incoming call" each second while the tab is not focused, and is given back after;
 *   under calm display (`quiet`) it says it steadily instead.
 */
export function useOfferAlerts(offers: Offer[], quiet: boolean) {
  const router = useRouter();
  const shown = useRef(new Map<string, Notification>());
  const seen = useRef(new Set<string>());

  useEffect(() => {
    const ids = new Set(offers.map(offer => offer.interactionId));
    for (const [id, notice] of shown.current) if (!ids.has(id)) { notice.close(); shown.current.delete(id); }
    for (const id of seen.current) if (!ids.has(id)) seen.current.delete(id);
    for (const offer of offers) {
      if (seen.current.has(offer.interactionId)) continue;
      seen.current.add(offer.interactionId);
      if (!away() || !desktopNoticesWanted()) continue;
      const { title, body } = offerNotice(offer);
      // Null where the browser shows none (not granted, or a platform that only notifies from a service worker); the band still rings.
      const notice = openDesktopNotice(
        { title, body, tag: `cape-offer-${offer.interactionId}`, requireInteraction: true, icon: "/apple-touch-icon.png" },
        () => { if (location.pathname !== "/console") router.push("/console"); },
      );
      if (notice) shown.current.set(offer.interactionId, notice);
    }
  }, [offers, router]);

  useEffect(() => {
    const live = shown.current;
    return () => { for (const notice of live.values()) notice.close(); live.clear(); };
  }, []);

  const flash = offers[0] ? offerNotice(offers[0]).title : null;
  useEffect(() => {
    if (!flash) return;
    let base = document.title, lit = false;
    const show = () => {
      if (document.title !== flash) base = document.title; // the page may have renamed itself meanwhile
      lit = away() && (quiet || !lit);
      document.title = lit ? flash : base;
    };
    show();
    const timer = setInterval(show, 1000);
    window.addEventListener("focus", show); window.addEventListener("blur", show); document.addEventListener("visibilitychange", show);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", show); window.removeEventListener("blur", show); document.removeEventListener("visibilitychange", show);
      if (document.title === flash) document.title = base;
    };
  }, [flash, quiet]);
}
