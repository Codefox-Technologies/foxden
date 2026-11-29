import { cache } from "react";
import { getDb } from "@/lib/db/client";
import { roomReadiness } from "@/lib/rooms/builder";
import { gateScreen } from "@/lib/rooms/gate/screens";
import { roomActivity } from "@/lib/rooms/visits/activity";
import { waitingQuestions } from "@/lib/rooms/visits/questions";
import { loadRoom } from "./room";

/**
 * What both the room's bar (the layout) and its page read, once per request: where the room stands, its gate, the
 * questions waiting on its owner, and its activity. Each asks `loadRoom` first, so a room the person may not see
 * answers none of them.
 */
export const roomReady = cache(async (id: string) => {
  const { room } = await loadRoom(id);
  return roomReadiness(getDb(), room, new Date());
});

export const roomGate = cache(async (id: string) => {
  const { room, viewer, manage } = await loadRoom(id);
  return gateScreen(getDb(), viewer, room, manage);
});

export const roomQuestions = cache(async (id: string) => waitingQuestions(getDb(), (await loadRoom(id)).room));

/** The room's activity with its latest events; null until it is published, when there is none to read. */
export const roomActivityOf = cache(async (id: string) => {
  const { room } = await loadRoom(id);
  const { state } = await roomReady(id);
  return state === "shared" || state === "closed" ? roomActivity(getDb(), room, new Date(), { timeline: 8 }) : null;
});

/** The three states a person reads: a room ready to publish is still a draft. */
export const barState = (state: "draft" | "ready" | "shared" | "closed"): "draft" | "published" | "closed" => (state === "shared" ? "published" : state === "closed" ? "closed" : "draft");

/** The part of the side panel an address names (`?panel=`), or null. */
export const sideTab = (raw: string | undefined | null): "share" | "activity" | "settings" | null => (raw === "share" || raw === "activity" || raw === "settings" ? raw : null);
