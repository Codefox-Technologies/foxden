import type { User } from "@/lib/auth/session";
import { aiReady } from "@/lib/ai/client";
import type { Db } from "@/lib/db/client";
import { and, asc, eq, isNull } from "drizzle-orm";
import { forms } from "@/lib/db/schema";
import type { PageRow, PageView } from "@/lib/pages/pages";
import { listTopics } from "@/lib/audience/topics";
import { rememberingSiteOn } from "@/lib/revenue/module";
import { menuForPage, menuHref } from "@/lib/pages/menus";
import { PAGE_STARTERS } from "@/lib/pages/starters";
import { adminSighting } from "@/lib/studio/material/screen-presence";
import { getStudioSettings, materialOn, sourceStates } from "@/lib/studio/settings";
import type { PagePressProps } from "@/components/studio/press/PagePress";
import { discardDraftAction, makeImageAction, pickAction } from "../studio/actions";
import { pictureIdeasFor } from "@/lib/studio/page-drafts";
import { draftBlockAction, draftPageAction, suggestPageWordsAction } from "./actions";
import { getDraft } from "@/lib/studio/drafts";
import type { PageEditorProps } from "@/components/page-editor/PageEditor";

const TAB_OF = { calls: "call", meetings: "meeting", pages: "page" } as const;

/**
 * Every topic, archived ones too, so a block that names one says so. `host`: a site that remembers visitors
 * holds the page's address.
 */
export async function editorDepth(db: Db, page: Pick<PageRow, "id" | "domainId">, host: string): Promise<NonNullable<PageEditorProps["depth"]>> {
  const [topics, remembering] = await Promise.all([listTopics(db, { archived: true }), rememberingSiteOn(host, db)]);
  return {
    topics: topics.map((t) => ({ id: t.id, name: t.name, archived: t.archivedAt !== null })),
    menu: await menuForPage(db, page.domainId, page.id),
    menuHref: menuHref(page.domainId),
    remembers: remembering !== null,
  };
}

/** Null while the studio would not draft. */
export async function pageStudio(db: Db, user: User, views: readonly PageView[]): Promise<PagePressProps | null> {
  if (!(await aiReady("best"))) return null;
  const reachable = sourceStates(await getStudioSettings(db)).filter((s) => s.connected && s.on);
  // The app's own live sign-up forms (no Pampas destination, none archived), by the names the Forms list shows.
  const live = await db
    .select({ id: forms.id, name: forms.name })
    .from(forms)
    .where(and(isNull(forms.archivedAt), eq(forms.kind, "growth")))
    .orderBy(asc(forms.name))
    .limit(200);
  const inbox = adminSighting()?.inbox;
  return {
    action: draftPageAction,
    ...(inbox ? { inbox } : {}),
    tabs: [...reachable.map((s) => TAB_OF[s.source]), "inside", "quote"],
    pick: pickAction,
    forms: live,
    shapes: [
      ...PAGE_STARTERS.filter((s) => s.id !== "blank").map((s) => ({
        value: `starter:${s.id}`,
        label: s.name,
        group: "Starters" as const,
      })),
      ...views
        .filter((v) => !v.page.archivedAt)
        .map((v) => ({
          value: `page:${v.page.id}`,
          label: v.page.name,
          group: "Pages" as const,
        })),
    ],
  };
}

/**
 * A block draft opened from its own page (`?studio=<draft>`) shows only while it is still ready and the
 * asker's.
 */
export async function builderStudio(db: Db, user: User, pageId: string, draftId: string | undefined): Promise<Pick<PageEditorProps, "blockStudio" | "suggestWords" | "initialProposal" | "pictures" | "ideas">> {
  const [best, fast, image] = await Promise.all([aiReady("best"), aiReady("fast"), aiReady("image")]);
  const out: Pick<PageEditorProps, "blockStudio" | "suggestWords" | "initialProposal" | "pictures" | "ideas"> = {};
  if (fast) out.suggestWords = suggestPageWordsAction;
  if (image) out.pictures = { make: makeImageAction, say: (await getStudioSettings(db)).sayAiPictures };
  const ideas = await pictureIdeasFor(db, pageId);
  if (Object.keys(ideas).length) out.ideas = ideas;
  if (!best) return out;
  const reachable = materialOn() ? sourceStates(await getStudioSettings(db)).filter((s) => s.connected && s.on) : [];
  const inbox = adminSighting()?.inbox;
  out.blockStudio = { write: draftBlockAction.bind(null, pageId), discard: discardDraftAction, tabs: reachable.map((s) => TAB_OF[s.source]), pick: pickAction, ...(inbox ? { inbox } : {}) };
  const draft = draftId ? await getDraft(db, user, draftId) : null;
  if (draft && draft.state === "ready" && draft.page && draft.target.place === "page_block" && draft.target.page_id === pageId) {
    out.initialProposal = { draftId: draft.id, blockId: draft.target.block_id, block: draft.page.document.blocks[0]!, notes: draft.notes, explanation: draft.explanation };
  }
  return out;
}
