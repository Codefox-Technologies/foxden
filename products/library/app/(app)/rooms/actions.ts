"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { RoomPreset } from "@/lib/db/schema";
import { addFromPage, removeItem } from "@/lib/rooms/items";
import { createRoomFor } from "@/lib/rooms/create-for";
import { newInviteeLink, revokeInvitee } from "@/lib/rooms/invitees";
import { publishVersion } from "@/lib/rooms/publish";
import { readRoomDeal } from "@/lib/integrations/fennec/rooms";
import { renameRoom, requireRoomManager, setRoomLogo, setRoomLook, setRoomsMayShow, updateRoomSettings } from "@/lib/rooms/rooms";
import { changedSettings } from "@/lib/rooms/settings-form";
import { shareDocs, shareNewRoom, shareWholeSpace, type ShareDocs } from "@/lib/rooms/simple";

/** Each action asks for its person itself, and lib/rooms decides what they may do. */

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const roomPaths = (roomId: string) => {
  revalidatePath("/rooms");
  revalidatePath(`/rooms/${roomId}`, "layout");
};

/**
 * Whom the room greets and its look are decided by `resolveFor`, never asked. Opened from a page, that
 * page goes in at its latest named version.
 */
export async function createRoomAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const user = await requireActionUser();
    id = await createRoomFor(getDb(), viewerOf(user), {
      for: text(form, "for"),
      fennecDeal: text(form, "fennecDeal") || null,
      preset: text(form, "preset") || null,
      name: text(form, "name") || null,
      ...(form.has("preparedFor") ? { preparedFor: text(form, "preparedFor") || null } : {}),
      spaceId: text(form, "spaceId") || null,
      pageId: text(form, "pageId") || null,
    });
  } catch (err) {
    return actionError(err, "Could not make the room.");
  }
  revalidatePath("/rooms");
  redirect(`/rooms/${id}?new=1${form.get("design") === "1" ? "&design=1" : ""}`);
}

export async function renameRoomAction(roomId: string, name: string): Promise<ActionState<{ name?: string }>> {
  try {
    const saved = await renameRoom(getDb(), viewerOf(await requireActionUser()), roomId, name);
    roomPaths(roomId);
    return { ok: true, name: saved };
  } catch (err) {
    return actionError(err, "Could not rename the room.");
  }
}

export async function readFennecDealAction(roomId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { room } = await requireRoomManager(getDb(), viewerOf(user), roomId);
    const read = await readRoomDeal(getDb(), room);
    if (!read.ok) return { error: read.message };
    roomPaths(roomId);
    return { ok: true, notice: read.row.accent || read.row.logoType ? "Read from Customers." : "Read from Customers: the company's brand kit has no colour or logo." };
  } catch (err) {
    return actionError(err, "Could not read the deal from Customers.");
  }
}

/**
 * Each field is sent beside what the form showed (`was_<field>`), and only a changed field is saved: a
 * form left open while someone else blocked a domain or unpublished the room must not write that back.
 */
export async function updateRoomSettingsAction(roomId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const patch = changedSettings(form);
    if (!Object.keys(patch).length) return { ok: true, notice: "Nothing changed." };
    await updateRoomSettings(getDb(), viewerOf(user), roomId, patch);
    roomPaths(roomId);
    return { ok: true, notice: "Saved." };
  } catch (err) {
    return actionError(err, "Could not save the room's settings.");
  }
}

export type LinkState = ActionState<{ link?: string; mailed?: boolean }>;

export async function setLookAction(roomId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setRoomLook(getDb(), viewerOf(user), roomId, { source: text(form, "source"), accent: text(form, "accent") });
    roomPaths(roomId);
    return { ok: true, notice: "Saved." };
  } catch (err) {
    return actionError(err, "Could not save the room's look.");
  }
}

export async function setLogoAction(roomId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    if (form.get("remove") === "1") await setRoomLogo(getDb(), viewerOf(user), roomId, null);
    else {
      const file = form.get("logo");
      if (!(file instanceof File) || !file.size) return { error: "Choose an image for the logo." };
      await setRoomLogo(getDb(), viewerOf(user), roomId, Buffer.from(await file.arrayBuffer()));
    }
    roomPaths(roomId);
    return { ok: true, notice: form.get("remove") === "1" ? "Logo removed." : "Logo saved." };
  } catch (err) {
    return actionError(err, "Could not save the logo.");
  }
}

const versionOf = (raw: string): number | "latest" | null => (raw === "latest" || raw === "" ? "latest" : Number.isInteger(Number(raw)) && Number(raw) >= 1 ? Number(raw) : null);

export async function publishAction(roomId: string, itemId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const version = versionOf(text(form, "version"));
    if (version === null) return { error: "Choose which version to publish." };
    const lockedPageId = text(form, "lockedPageId");
    const locked = form.has("lockedPageId") ? (lockedPageId ? { pageId: lockedPageId, version: versionOf(text(form, "lockedVersion")) ?? "latest" } : null) : undefined;
    const done = await publishVersion(getDb(), viewerOf(user), itemId, { version, locked });
    roomPaths(roomId);
    return { ok: true, notice: `Published version ${done.version}. Visitors see it marked as updated.` };
  } catch (err) {
    return actionError(err, "Could not publish it.");
  }
}

export async function removeItemAction(roomId: string, itemId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await removeItem(getDb(), viewerOf(user), itemId);
    roomPaths(roomId);
    return { ok: true, notice: "Taken out of the room." };
  } catch (err) {
    return actionError(err, "Could not take it out.");
  }
}

export async function revokeInviteeAction(roomId: string, inviteeId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await revokeInvitee(getDb(), viewerOf(user), inviteeId);
    roomPaths(roomId);
    return { ok: true, notice: "Their link has stopped." };
  } catch (err) {
    return actionError(err, "Could not revoke it.");
  }
}

export async function newInviteeLinkAction(roomId: string, inviteeId: string, send: boolean): Promise<LinkState> {
  try {
    const user = await requireActionUser();
    const made = await newInviteeLink(getDb(), viewerOf(user), inviteeId, { send });
    roomPaths(roomId);
    return { ok: true, link: made.link, mailed: made.mailed };
  } catch (err) {
    return actionError(err, "Could not make a new link.");
  }
}

export async function setRoomsMayShowAction(spaceId: string, value: boolean): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setRoomsMayShow(getDb(), viewerOf(user), spaceId, value);
    revalidatePath("/s", "layout");
    return { ok: true, notice: value ? "Rooms may show this space's pages." : "Rooms may no longer show this space's pages." };
  } catch (err) {
    return actionError(err, "Could not change it.");
  }
}

export async function addPageToRoomAction(pageId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const roomId = text(form, "roomId");
    const version = versionOf(text(form, "version"));
    if (!roomId) return { error: "Choose a room." };
    if (typeof version !== "number") return { error: "Choose which version to show." };
    const status = await addFromPage(getDb(), viewerOf(user), roomId, { pageId, version, title: text(form, "title") || null, summary: text(form, "summary") || null }, text(form, "review"));
    roomPaths(roomId);
    return { ok: true, notice: status === "draft" ? "Added to the draft. Publish the room when you’re ready." : status === "closed" ? "Added to the closed room. It stays closed until you publish it again." : "Added and published to the room." };
  } catch (err) {
    return actionError(err, "Could not add it to the room.");
  }
}

export type ShareDocsState = ({ ok: true } & ShareDocs) | { ok?: false; error: string };

export async function shareDocsAction(q: string, picked: string[], fromSpaceId: string | null, all = false): Promise<ShareDocsState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    return { ok: true, ...(await shareDocs(getDb(), viewer, { q: String(q).slice(0, 200), picked: picked.slice(0, 50).map(String), fromSpaceId, all })) };
  } catch (err) {
    return { error: actionError(err, "The documents could not be read.").error ?? "The documents could not be read." };
  }
}

export async function shareNewRoomAction(name: string, pageIds: string[], fromSpaceId: string | null, whole = false, preset: string | null = null): Promise<ActionState<{ roomId?: string }>> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const kind = preset ? (String(preset).slice(0, 40) as RoomPreset) : null;
    const roomId = whole && fromSpaceId ? await shareWholeSpace(getDb(), viewer, fromSpaceId, String(name), kind) : await shareNewRoom(getDb(), viewer, { name: String(name), pageIds: pageIds.slice(0, 51).map(String), fromSpaceId, preset: kind });
    roomPaths(roomId);
    return { ok: true, roomId };
  } catch (err) {
    return actionError(err, "Could not make the room.");
  }
}

export async function shareLaterAction(name: string, fromSpaceId: string | null, preset: string | null = null): Promise<ActionState> {
  let id: string;
  try {
    id = await shareNewRoom(getDb(), viewerOf(await requireActionUser()), { name: String(name), pageIds: [], fromSpaceId, later: true, preset: preset ? (String(preset).slice(0, 40) as RoomPreset) : null });
  } catch (err) {
    return actionError(err, "Could not make the room.");
  }
  revalidatePath("/rooms");
  redirect(`/rooms/${id}?new=1`);
}
