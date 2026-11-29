"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { reportFrame } from "@/lib/artifacts/frames";
import type { FrameAnswer } from "@/components/artifacts/actions";
import { editorFrame } from "@/lib/rooms/frames";
import { discardFrontDraft, frontFromLayout, frontLayouts, makeFrontPage, useFrontDraft, type FrontLayout } from "@/lib/rooms/front-design";
import { addFrontPage, setFrontPage, setSections } from "@/lib/rooms/front-page";
import { reorderItems } from "@/lib/rooms/items";
import { reorderContent } from "@/lib/rooms/whole";
import { findPages, pickerSpaces } from "@/lib/rooms/picker";
import { requireRoomManager } from "@/lib/rooms/rooms";

/**
 * The front page, chosen on the room itself (components/rooms/editor/RoomEditor.tsx): Standard or Custom, which page the custom one
 * is, and the headings the standard list is grouped under. Each asks for its person itself; lib/rooms/front-page.ts
 * decides what they may do.
 */

const refresh = (roomId: string) => {
  revalidatePath("/rooms");
  revalidatePath(`/rooms/${roomId}`, "layout");
};

/** Makes an item of the room its front page (Custom), or, with null, goes back to the list (Standard). */
export async function setFrontPageAction(roomId: string, itemId: string | null): Promise<ActionState> {
  try {
    await setFrontPage(getDb(), viewerOf(await requireActionUser()), roomId, itemId);
    refresh(roomId);
    return { ok: true, notice: itemId ? "That page is the room's front page now." : "The room opens on the standard front page now." };
  } catch (err) {
    return actionError(err, "The front page did not change.");
  }
}

export interface InteractivePage {
  id: string;
  title: string;
  space: string;
  version: number;
  versionName: string | null;
}

export type InteractiveState = { ok: true; pages: InteractivePage[] } | { ok?: false; error: string };

/** Interactive pages that can go in this room, by title: from the spaces it may show, with a saved version. */
export async function findInteractivePagesAction(roomId: string, q: string): Promise<InteractiveState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const db = getDb();
    const { room } = await requireRoomManager(db, viewer, roomId);
    const spaces = new Map((await pickerSpaces(db, viewer, room)).filter((s) => s.source && !s.refused).map((s) => [s.id, s.name]));
    // The picker's own search, read deep enough that a space of mostly docs still gives its interactive pages.
    const found = await findPages(db, viewer, { q, limit: 400 });
    const pages = found
      .filter((p) => p.kind === "artifact" && p.version !== null && spaces.has(p.spaceId))
      .sort((a, b) => Number(b.spaceId === room.spaceId) - Number(a.spaceId === room.spaceId))
      .slice(0, 40)
      .map((p) => ({ id: p.id, title: p.title, space: spaces.get(p.spaceId)!, version: p.version!, versionName: p.versionName }));
    return { ok: true, pages };
  } catch (err) {
    return actionError(err, "Could not search the pages.") as { error: string };
  }
}

/** Adds an interactive page to the room as its front page, published as any item is. */
export async function addFrontPageAction(roomId: string, pageId: string): Promise<ActionState> {
  try {
    await addFrontPage(getDb(), viewerOf(await requireActionUser()), roomId, pageId);
    refresh(roomId);
    return { ok: true, notice: "Added to the room, and it is the front page now." };
  } catch (err) {
    return actionError(err, "It was not added.");
  }
}

/** The headings the standard list is grouped under, one for each item named; blank is none. */
export async function setSectionsAction(roomId: string, entries: Array<{ itemId: string; section: string }>): Promise<ActionState> {
  try {
    await setSections(getDb(), viewerOf(await requireActionUser()), roomId, entries);
    refresh(roomId);
    return { ok: true, notice: "Saved. The list is grouped that way for everyone who opens the room." };
  } catch (err) {
    return actionError(err, "The sections were not saved.");
  }
}

/**
 * The order and the headings the room's list now shows, saved together: what dragging a page from one section to
 * another changes (components/rooms/editor/RoomEditor.tsx). `order` is what `reorderItems` takes, or, with `whole`,
 * what `reorderContent` takes (whole spaces and folders that keep up, and the pages added alone).
 */
export async function arrangeAction(roomId: string, arrangement: { order: string[]; whole: boolean; sections: Array<{ itemId: string; section: string }> }): Promise<ActionState> {
  try {
    const viewer = viewerOf(await requireActionUser());
    const db = getDb();
    if (arrangement.sections.length) await setSections(db, viewer, roomId, arrangement.sections);
    if (arrangement.whole) await reorderContent(db, viewer, roomId, arrangement.order);
    else await reorderItems(db, viewer, roomId, arrangement.order);
    refresh(roomId);
    return { ok: true };
  } catch (err) {
    return actionError(err, "The room's order did not change.");
  }
}

/** A frame for an interactive page of the room, on the room's own page: for its managers (lib/rooms/frames.ts `editorFrame`). */
export async function editorFrameAction(roomId: string, itemId: string): Promise<FrameAnswer> {
  try {
    return await editorFrame(getDb(), viewerOf(await requireActionUser()), roomId, itemId);
  } catch (err) {
    return { error: actionError(err, "Could not show this page.").error ?? "Could not show this page." };
  }
}

/** A frame that tried to leave, reported by the room's page: its version is flagged when the person can edit the page, as on the page's own screen. */
export async function editorReportFrameAction(roomId: string, token: string): Promise<void> {
  if (await reportFrame(getDb(), token, viewerOf(await requireActionUser()))) refresh(roomId);
}

export type FrontMadeState = ActionState<{ pageId?: string; dropped?: number; /** Saved as the room's draft front page: nobody outside sees it until it is used. */ waiting?: boolean }>;

/** What a page made on a published room is told: it waits, and visitors see what they saw. */
const WAITS = "Saved as a draft front page. People keep the front page they have until you use this one.";

const made = (roomId: string, done: { pageId: string; dropped: number; waiting: boolean }, notice: string): FrontMadeState => {
  refresh(roomId);
  return { ok: true, pageId: done.pageId, dropped: done.dropped, waiting: done.waiting, notice: done.waiting ? WAITS : notice };
};

/** The one step that puts a draft front page in front of the room's people (lib/rooms/front-design.ts `useFrontDraft`). */
export async function useFrontDraftAction(roomId: string): Promise<ActionState> {
  try {
    await useFrontDraft(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, notice: "It opens the room now." };
  } catch (err) {
    return actionError(err, "The front page did not change.");
  }
}

/** Lets the draft front page go: the room keeps the front page it has, and the page stays in the library. */
export async function discardFrontDraftAction(roomId: string): Promise<ActionState> {
  try {
    await discardFrontDraft(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, notice: "The draft front page is set aside. It is still in your library, marked internal so that no room shows it." };
  } catch (err) {
    return actionError(err, "The draft was not set aside.");
  }
}

/** A custom front page from HTML the owner uploaded or pasted (lib/rooms/front-design.ts). */
export async function makeFrontPageAction(roomId: string, input: { title: string; html: string }): Promise<FrontMadeState> {
  try {
    const user = await requireActionUser();
    return made(roomId, await makeFrontPage(getDb(), viewerOf(user), { id: user.id, kind: user.kind }, roomId, input), "Saved as an interactive page, and it opens the room now.");
  } catch (err) {
    return actionError(err, "The page was not made.");
  }
}

export type LayoutsState = { ok: true; layouts: FrontLayout[] } | { ok?: false; error: string };

/** The company's saved layouts this room may start from. */
export async function frontLayoutsAction(roomId: string): Promise<LayoutsState> {
  try {
    return { ok: true, layouts: await frontLayouts(getDb(), viewerOf(await requireActionUser()), roomId) };
  } catch (err) {
    return actionError(err, "The layouts could not be read.") as { error: string };
  }
}

/** A copy of a saved layout as this room's front page. */
export async function frontFromLayoutAction(roomId: string, templateId: string): Promise<FrontMadeState> {
  try {
    return made(roomId, await frontFromLayout(getDb(), viewerOf(await requireActionUser()), roomId, templateId), "A copy of that layout opens the room now.");
  } catch (err) {
    return actionError(err, "The page was not made.");
  }
}

// "Design it with AI" is a route, not an action here: POST /api/rooms/:id/front-design, which can say it is still
// working while the model writes (app/api/rooms/[id]/front-design/route.ts).
