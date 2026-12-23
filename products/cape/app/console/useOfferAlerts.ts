"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { desktopNoticesWanted, openDesktopNotice } from "@/packages/brand/react/desktop-notifications";
import { callerText, type Offer } from "./OfferBand";

function offerNotice(offer: Offer): { title: string; body: string } {
  if (offer.consult) return { title: "A colleague is asking for you", body: `${offer.consult.fromName} wants to talk to you about a caller` };
  const people = offer.contact?.people ?? [], number = callerText(offer, "A caller");
  const who = people.length === 1 ? `${people[0].name}${people[0].company ? ` (${people[0].company})` : ""}, ${number}` : number;
  return { title: "Incoming call", body: `${who} rang your ${offer.numberLabel ? `${offer.numberLabel} number` : "number"}` };
}

const away = () => document.hidden || !document.hasFocus();

/**
 * `tag` is the interaction, so a repeat replaces the notice. The per-browser choice is the suite's
 * (`desktop-notifications.ts`).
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
      if (document.title !== flash) base = document.title;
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
