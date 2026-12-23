"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { followThread, stopThread } from "@/lib/listening/follows";
import { feedAddress } from "@/lib/listening/sources/feed-address";
import { saveSourceKey, addListeningFeed, readSourceNow, removeListeningFeed, updateListeningSource } from "@/lib/listening/sources/state";
import { addProvider, removeProvider, saveRedditApp } from "@/lib/listening/sources/bought";
import { FEED_COPY, MASTODON_COPY, PROVIDER_COPY, REDDIT_COPY, SOURCES_COPY } from "@/lib/listening/sources/words";
import type { ServersState } from "@/components/listening/MastodonServers";

export async function followAction(_previous: ActionState, data: FormData): Promise<ActionState> {
  try {
    const result = await followThread(getDb(), await requireActionUser(), data.get("url"), Number(data.get("days")));
    if (isRefused(result)) return result;
    revalidatePath("/listening");
    return { ok: true, notice: "Following new replies. The first check is due now." };
  } catch (error) {
    return actionError(error, "The conversation could not be followed.");
  }
}

export async function stopFollowingAction(id: string, _previous: ActionState, _data: FormData): Promise<ActionState> {
  try {
    const done = await stopThread(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: "Stopped following this conversation." };
  } catch (error) {
    return actionError(error, "This link could not be stopped.");
  }
}

export async function setSourceOnAction(source: string, on: boolean): Promise<ActionState> {
  try {
    const done = await updateListeningSource(getDb(), await requireActionUser(), { source, on });
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: on ? SOURCES_COPY.on(done.source.label) : SOURCES_COPY.off(done.source.label) };
  } catch (err) {
    return actionError(err, "The source could not be changed. Try again.");
  }
}

export async function readSourceNowAction(source: string): Promise<ActionState> {
  try {
    const done = await readSourceNow(getDb(), await requireActionUser(), source);
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: SOURCES_COPY.readNowAsked };
  } catch (err) {
    return actionError(err, "It could not be asked. Try again.");
  }
}

export async function saveSourceKeyAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const remove = form.get("remove") === "on";
  try {
    const result = await saveSourceKey(getDb(), await requireActionUser(), id, String(form.get("key") ?? ""), remove, {
      provider: String(form.get("provider") ?? ""), storageAllowed: form.get("storage") === "on", monitors: String(form.get("monitors") ?? ""),
      networks: form.getAll("networks").map(String), listings: String(form.get("listings") ?? ""),
    });
    if ("error" in result) return { error: result.error! };
    revalidatePath("/listening");
    return { ok: true, notice: remove ? "Key removed and source turned off." : "Key saved. Check the source switch before reading." };
  } catch {
    return { error: "Could not save this key. Check your access and try again." };
  }
}

export async function addFeedAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addListeningFeed(getDb(), await requireActionUser(), feedAddress(form.get("url") ?? "", form.get("format") ?? "feed"));
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: `${FEED_COPY.added(done.feed.title)}${done.turnedOn ? ` ${FEED_COPY.turnedOn}` : ""}` };
  } catch (err) {
    return actionError(err, "The feed could not be added. Try again.");
  }
}

export async function removeFeedAction(feedId: string): Promise<ActionState> {
  try {
    const done = await removeListeningFeed(getDb(), await requireActionUser(), feedId);
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: FEED_COPY.removed };
  } catch (err) {
    return actionError(err, "The feed could not be removed. Try again.");
  }
}

export async function setMastodonServersAction(_prev: ServersState, form: FormData): Promise<ServersState> {
  try {
    const done = await updateListeningSource(getDb(), await requireActionUser(), { source: "mastodon", mastodonServers: form.getAll("servers").map(String) });
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: done.changed ? MASTODON_COPY.saved(done.source.servers.length) : "Nothing changed.", checked: done.checked };
  } catch (err) {
    return actionError(err, "The servers could not be saved. Try again.");
  }
}

/** A person's only: it hands over the app's secret. Reddit is asked once for a token before anything is kept. */
export async function saveRedditAppAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await saveRedditApp(getDb(), await requireActionUser(), {
      clientId: String(form.get("client_id") ?? ""),
      secret: String(form.get("secret") ?? ""),
      username: String(form.get("username") ?? ""),
      subreddits: form.getAll("subreddits").map(String),
      approved: form.get("approved") === "on",
    });
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: done.turnedOn ? REDDIT_COPY.saved : REDDIT_COPY.savedAgain };
  } catch (err) {
    return actionError(err, "Reddit's app could not be saved. Try again.");
  }
}

/** The door and its secret, shown once. */
export type ProviderState = ActionState & { door?: { name: string; address: string; secret: string } };

/** A person's only: it mints the door's secret, shown once. */
export async function addProviderAction(_prev: ProviderState, form: FormData): Promise<ProviderState> {
  try {
    const keep = String(form.get("keep_hours") ?? "").trim();
    const done = await addProvider(getDb(), await requireActionUser(), {
      name: String(form.get("name") ?? ""),
      termsUrl: String(form.get("terms_url") ?? ""),
      licence: form.get("licence") === "on",
      keepHours: keep ? Number(keep) : null,
      sendsToAi: form.get("sends_to_ai") === "on",
      watchItemIds: form.getAll("watch_item_ids").map(String).filter(Boolean),
    });
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, door: { name: done.provider.label, address: done.provider.address, secret: done.secret } };
  } catch (err) {
    return actionError(err, "The data provider could not be added. Try again.");
  }
}

export async function removeProviderAction(source: string): Promise<ActionState> {
  try {
    const done = await removeProvider(getDb(), await requireActionUser(), source);
    if (isRefused(done)) return done;
    revalidatePath("/listening");
    return { ok: true, notice: PROVIDER_COPY.removed };
  } catch (err) {
    return actionError(err, "The data provider could not be removed. Try again.");
  }
}
