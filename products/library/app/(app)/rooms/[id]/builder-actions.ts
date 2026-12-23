"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { liveItems } from "@/lib/rooms/deliver";
import { addItems, cleanTitle, removeItems, updateItem, type ItemPick } from "@/lib/rooms/items";
import { askRoomsMayShow, findPages, pickerSpaces, type PickerPage, type PickerSpace } from "@/lib/rooms/picker";
import { publishVersion } from "@/lib/rooms/publish";
import { requireRoomManager, setRoomsMayShow } from "@/lib/rooms/rooms";
import { setItemOpens } from "@/lib/rooms/gate/manage";
import type { OpensChoice } from "@/lib/rooms/gate/opens";
import { pageVersions } from "@/lib/rooms/screens";
import { addFolderToRoom, addSpaceToRoom, removeEntry, setEntryOpens, setRoomKeepsUp, type WholeAdded } from "@/lib/rooms/whole";
import { getPage, recentPages } from "@/lib/pages/queries";

/** Each action asks for its person itself; lib/rooms decides what they may do. */

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();
const on = (form: FormData, key: string) => form.get(key) === "on";
const refresh = (roomId: string) => {
  revalidatePath("/rooms");
  revalidatePath(`/rooms/${roomId}`, "layout");
};

export type PickerState = { ok: true; spaces: PickerSpace[]; pages: PickerPage[]; own: string; recent: string[]; inRoom: string[] } | { ok?: false; error: string };

/** With nothing typed, it starts on pages that can go in, never on ones that cannot. */
export async function findPagesAction(roomId: string, q: string, spaceId: string | null): Promise<PickerState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const db = getDb();
    const { room } = await requireRoomManager(db, viewer, roomId);
    const spaces = await pickerSpaces(db, viewer, room);
    // Narrowed to a space only where the picker lists it: a space it does not offer (an agent's own personal space) is not searched by naming it.
    const within = spaceId && spaces.some((s) => s.id === spaceId) ? spaceId : null;
    const inRoom = (await liveItems(db, room, { readOnly: true })).flatMap((i) => (i.pageId ? [i.pageId] : []));
    const shown = (list: PickerPage[]) => list.map((p) => ({ ...p, ...cleanTitle(p) }));
    if (q.trim() || within) return { ok: true, spaces, pages: shown(await findPages(db, viewer, { q, spaceId: within })), own: room.spaceId, recent: [], inRoom };
    const open = new Set(spaces.filter((s) => s.source && !s.refused && s.id !== room.spaceId).map((s) => s.id));
    const opened = (await recentPages(db, viewer, 30)).map((r) => r.id);
    const [own, lately] = await Promise.all([findPages(db, viewer, { spaceId: room.spaceId }), opened.length ? findPages(db, viewer, { ids: opened, limit: 30 }) : Promise.resolve([])]);
    const recent = opened.map((id) => lately.find((p) => p.id === id)).filter((p): p is PickerPage => !!p && open.has(p.spaceId) && !p.kept).slice(0, 12);
    return { ok: true, spaces, pages: shown([...own, ...recent]), own: room.spaceId, recent: recent.map((p) => p.id), inRoom };
  } catch (err) {
    return actionError(err, "Could not search the pages.") as { error: string };
  }
}

export type AddedState = ActionState<{ added?: string[] }>;

export async function addItemsAction(roomId: string, picks: ItemPick[]): Promise<AddedState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const added = await addItems(getDb(), viewer, roomId, picks);
    refresh(roomId);
    return { ok: true, added, notice: added.length === 1 ? "Added to the room and published." : `Added ${added.length} to the room and published.` };
  } catch (err) {
    return actionError(err, "Could not add them to the room.");
  }
}

export async function removeItemsAction(roomId: string, itemIds: string[]): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    await removeItems(getDb(), viewer, roomId, itemIds);
    refresh(roomId);
    return { ok: true, notice: "Taken out again." };
  } catch (err) {
    return actionError(err, "Could not take them out.");
  }
}

export async function letRoomsShowAction(roomId: string, spaceId: string): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const { room } = await requireRoomManager(getDb(), viewer, roomId);
    // Only a space the picker lists is opened to rooms from here (never an agent's own personal space, which it does not offer).
    if (!(await pickerSpaces(getDb(), viewer, room)).some((s) => s.id === spaceId && !s.refused)) return { error: "That space is not one this room can show pages from." };
    await setRoomsMayShow(getDb(), viewer, spaceId, true);
    revalidatePath("/s", "layout");
    refresh(roomId);
    return { ok: true, notice: "Rooms may show its pages now." };
  } catch (err) {
    return actionError(err, "Could not change it.");
  }
}

export async function askRoomsMayShowAction(roomId: string, spaceId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const told = await askRoomsMayShow(getDb(), { ...viewerOf(user), name: user.name }, roomId, spaceId);
    return { ok: true, notice: told === 1 ? "Asked. Its manager is told in their inbox." : `Asked. Its ${told} managers are told in their inbox.` };
  } catch (err) {
    return actionError(err, "Could not ask them.");
  }
}

export type VersionsState = { ok: true; versions: Array<{ number: number; name: string | null; createdAt: Date }> } | { ok?: false; error: string };

export async function itemVersionsAction(roomId: string, pageId: string): Promise<VersionsState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    await requireRoomManager(getDb(), viewer, roomId);
    const page = await getPage(getDb(), viewer, pageId);
    if (!page) return { error: "That page does not exist, or you cannot open it." };
    return { ok: true, versions: (await pageVersions(getDb(), viewer.organisationId, page.id)).versions };
  } catch (err) {
    return actionError(err, "Could not read its versions.") as { error: string };
  }
}

const versionOf = (raw: string): number | "latest" | null => (raw === "latest" || raw === "" ? "latest" : Number.isInteger(Number(raw)) && Number(raw) >= 1 ? Number(raw) : null);

/**
 * A change to the version, or to what shows while locked, is published as a separate act and recorded as
 * one.
 */
export async function saveItemAction(roomId: string, itemId: string, shown: { version: number | null; lockedPageId: string | null }, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    await updateItem(getDb(), viewer, itemId, {
      title: text(form, "title"),
      summary: text(form, "summary"),
      slug: text(form, "slug"),
      aliases: text(form, "aliases"),
      downloadAlias: text(form, "downloadAlias"),
      downloadName: text(form, "downloadName"),
      downloads: on(form, "downloads"),
      watermark: on(form, "watermark"),
      print: on(form, "print"),
      gated: form.has("gated") ? on(form, "gated") : text(form, "gatedWas") === "on",
      isHome: on(form, "isHome"),
    });
    let notice = "Saved.";
    const opens = form.has("opens") ? opensOf(text(form, "opens")) : null;
    if (opens && text(form, "opens") !== text(form, "opensWas")) await setItemOpens(getDb(), viewer, itemId, opens);
    if (form.has("version")) {
      const version = versionOf(text(form, "version"));
      if (version === null) return { error: "Choose which version to show." };
      const lockedPageId = text(form, "lockedPageId") || null;
      const lockedChanged = form.has("lockedPageId") && lockedPageId !== shown.lockedPageId;
      if ((version !== "latest" && version !== shown.version) || lockedChanged) {
        const done = await publishVersion(getDb(), viewer, itemId, { version, locked: lockedChanged ? (lockedPageId ? { pageId: lockedPageId, version: "latest" } : null) : undefined });
        notice = `Saved, and version ${done.version} published. Visitors see it marked as updated.`;
      }
    }
    refresh(roomId);
    return { ok: true, notice };
  } catch (err) {
    return actionError(err, "Could not save the item.");
  }
}

const opensOf = (raw: string): OpensChoice | null => (raw === "now" || raw === "nda" || raw === "approval" ? raw : raw.startsWith("step:") && raw.length > 5 ? { stepId: raw.slice(5) } : null);

export type OpensState = ActionState<{ added?: string | null }>;

export async function setItemOpensAction(roomId: string, itemId: string, raw: string): Promise<OpensState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const opens = opensOf(raw);
    if (!opens) return { error: "Choose when it opens." };
    const done = await setItemOpens(getDb(), viewer, itemId, opens);
    refresh(roomId);
    return { ok: true, added: done.added, notice: done.added ? (opens === "nda" ? "It opens after they accept the NDA. Read its starter terms before you publish: Share, under Steps before they can open it." : "It opens after you let them in. You will see each ask in Activity.") : opens === "now" ? "It opens now." : "Saved." };
  } catch (err) {
    return actionError(err, "Could not change when it opens.");
  }
}


/**
 * On, an edit saved to a page reaches the people in the room straight away; off, each page goes back to
 * the version last published to it.
 */
export async function setKeepsUpAction(roomId: string, keepsUp: boolean): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    await setRoomKeepsUp(getDb(), viewer, roomId, keepsUp);
    refresh(roomId);
    return { ok: true, notice: keepsUp ? "This room keeps up with its pages now. A saved edit reaches the people in it straight away." : "This room no longer keeps up. Each page shows the version last published to it." };
  } catch (err) {
    return actionError(err, "Could not change it.");
  }
}

export type WholeState = ActionState<{ whole?: WholeAdded }>;

export async function addWholeAction(roomId: string, what: { spaceId: string } | { pageId: string }): Promise<WholeState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const whole = "spaceId" in what ? await addSpaceToRoom(getDb(), viewer, roomId, what.spaceId) : await addFolderToRoom(getDb(), viewer, roomId, what.pageId);
    refresh(roomId);
    return { ok: true, whole };
  } catch (err) {
    return actionError(err, "Could not add it to the room.");
  }
}

export async function removeEntryAction(roomId: string, entryId: string): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    await removeEntry(getDb(), viewer, entryId);
    refresh(roomId);
    return { ok: true, notice: "Taken out of the room." };
  } catch (err) {
    return actionError(err, "Could not take it out.");
  }
}

export async function setEntryOpensAction(roomId: string, entryId: string, raw: string): Promise<OpensState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const opens = opensOf(raw);
    if (!opens) return { error: "Choose when its pages open." };
    const done = await setEntryOpens(getDb(), viewer, entryId, opens);
    refresh(roomId);
    return { ok: true, added: done.added, notice: opens === "now" ? "Its pages open now, and so will new ones." : done.added ? "Its pages open after that step, and so will new ones. The step is in Share." : "Its pages open after that step, and so will new ones." };
  } catch (err) {
    return actionError(err, "Could not change when its pages open.");
  }
}

