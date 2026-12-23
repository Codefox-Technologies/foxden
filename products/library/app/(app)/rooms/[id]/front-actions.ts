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

/** Each action asks for its person itself; lib/rooms/front-page.ts decides what they may do. */

const refresh = (roomId: string) => {
  revalidatePath("/rooms");
  revalidatePath(`/rooms/${roomId}`, "layout");
};

export async function setFrontPageAction(roomId: string, itemId: string | null): Promise<ActionState> {
  try {
    await setFrontPage(getDb(), viewerOf(await requireActionUser()), roomId, itemId);
    refresh(roomId);
    return { ok: true, notice: itemId ? "That page is the room's front page now." : "The room opens on the standard front page now." };
  } catch (err) {
    return actionError(err, "The front page did not change.");
  }
}

interface InteractivePage {
  id: string;
  title: string;
  space: string;
  version: number;
  versionName: string | null;
}

export type InteractiveState = { ok: true; pages: InteractivePage[] } | { ok?: false; error: string };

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

export async function addFrontPageAction(roomId: string, pageId: string): Promise<ActionState> {
  try {
    await addFrontPage(getDb(), viewerOf(await requireActionUser()), roomId, pageId);
    refresh(roomId);
    return { ok: true, notice: "Added to the room, and it is the front page now." };
  } catch (err) {
    return actionError(err, "It was not added.");
  }
}

export async function setSectionsAction(roomId: string, entries: Array<{ itemId: string; section: string }>): Promise<ActionState> {
  try {
    await setSections(getDb(), viewerOf(await requireActionUser()), roomId, entries);
    refresh(roomId);
    return { ok: true, notice: "Saved. The list is grouped that way for everyone who opens the room." };
  } catch (err) {
    return actionError(err, "The sections were not saved.");
  }
}

/** `order` is what `reorderItems` takes, or, with `whole`, what `reorderContent` takes. */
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

export async function editorFrameAction(roomId: string, itemId: string): Promise<FrameAnswer> {
  try {
    return await editorFrame(getDb(), viewerOf(await requireActionUser()), roomId, itemId);
  } catch (err) {
    return { error: actionError(err, "Could not show this page.").error ?? "Could not show this page." };
  }
}

/** The version is flagged only when the person can edit the page. */
export async function editorReportFrameAction(roomId: string, token: string): Promise<void> {
  if (await reportFrame(getDb(), token, viewerOf(await requireActionUser()))) refresh(roomId);
}

export type FrontMadeState = ActionState<{ pageId?: string; dropped?: number; /** Saved as the room's draft front page: nobody outside sees it until it is used. */ waiting?: boolean }>;

const WAITS = "Saved as a draft front page. People keep the front page they have until you use this one.";

const made = (roomId: string, done: { pageId: string; dropped: number; waiting: boolean }, notice: string): FrontMadeState => {
  refresh(roomId);
  return { ok: true, pageId: done.pageId, dropped: done.dropped, waiting: done.waiting, notice: done.waiting ? WAITS : notice };
};

export async function useFrontDraftAction(roomId: string): Promise<ActionState> {
  try {
    await useFrontDraft(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, notice: "It opens the room now." };
  } catch (err) {
    return actionError(err, "The front page did not change.");
  }
}

export async function discardFrontDraftAction(roomId: string): Promise<ActionState> {
  try {
    await discardFrontDraft(getDb(), viewerOf(await requireActionUser()), roomId);
    refresh(roomId);
    return { ok: true, notice: "The draft front page is set aside. It is still in your library, marked internal so that no room shows it." };
  } catch (err) {
    return actionError(err, "The draft was not set aside.");
  }
}

export async function makeFrontPageAction(roomId: string, input: { title: string; html: string }): Promise<FrontMadeState> {
  try {
    const user = await requireActionUser();
    return made(roomId, await makeFrontPage(getDb(), viewerOf(user), { id: user.id, kind: user.kind }, roomId, input), "Saved as an interactive page, and it opens the room now.");
  } catch (err) {
    return actionError(err, "The page was not made.");
  }
}

export type LayoutsState = { ok: true; layouts: FrontLayout[] } | { ok?: false; error: string };

export async function frontLayoutsAction(roomId: string): Promise<LayoutsState> {
  try {
    return { ok: true, layouts: await frontLayouts(getDb(), viewerOf(await requireActionUser()), roomId) };
  } catch (err) {
    return actionError(err, "The layouts could not be read.") as { error: string };
  }
}

export async function frontFromLayoutAction(roomId: string, templateId: string): Promise<FrontMadeState> {
  try {
    return made(roomId, await frontFromLayout(getDb(), viewerOf(await requireActionUser()), roomId, templateId), "A copy of that layout opens the room now.");
  } catch (err) {
    return actionError(err, "The page was not made.");
  }
}

