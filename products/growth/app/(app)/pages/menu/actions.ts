"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { publishSiteMenu, releaseSiteMenuAsk, sendBackSiteMenuAsk, setSiteMenu, unpublishSiteMenu } from "@/lib/pages/menus";

/**
 * The menu drawer's changes (pages depth, DESIGN 6.3), each one call to the function a tool calls (`lib/pages/menus.ts`):
 * Save (`set_site_menu`), Publish (`publish_site_menu`), Take it off (`unpublish_site_menu`), and a waiting ask's two
 * answers, a person's alone. `domainId` is "" for the pages on Growth's own address.
 */

const domainOf = (raw: string) => (raw ? raw : null);
const refresh = () => revalidatePath("/pages");

/** Save: the draft list, in order. Nothing public changes. */
export async function saveMenuAction(domainId: string, items: unknown): Promise<ActionState> {
  try {
    const done = await setSiteMenu(getDb(), await requireActionUser(), domainOf(domainId), items);
    if ("error" in done) return done;
    refresh();
    return { notice: "The menu's draft is saved." };
  } catch (err) {
    return actionError(err, "The menu could not be saved. Try again.");
  }
}

/** Publish, carrying the fingerprint of what the screen drew (the live menu and the draft). */
export async function publishMenuAction(domainId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await publishSiteMenu(getDb(), await requireActionUser(), domainOf(domainId), { via: "screen", fingerprint });
    if ("error" in done) return done;
    refresh();
    return { notice: done.outcome === "taken_off" ? "The menu is off the site." : done.outcome === "asked" ? "It waits for a person." : "The menu is live." };
  } catch (err) {
    return actionError(err, "The menu could not be published. Try again.");
  }
}

/** Take it off: every menu block at this address draws nothing. Never held. */
export async function takeMenuOffAction(domainId: string): Promise<ActionState> {
  try {
    const done = await unpublishSiteMenu(getDb(), await requireActionUser(), domainOf(domainId));
    if ("error" in done) return done;
    refresh();
    return { notice: "The menu is off the site." };
  } catch (err) {
    return actionError(err, "The menu could not be taken off. Try again.");
  }
}

/** A waiting ask's Publish it: exactly the list asked for, bound to what the screen drew. A person's act; no tool. */
export async function releaseMenuAskAction(domainId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseSiteMenuAsk(getDb(), await requireActionUser(), domainOf(domainId), fingerprint);
    if ("error" in done) return done;
    refresh();
    return { notice: "The menu is live, as asked." };
  } catch (err) {
    return actionError(err, "The menu could not be published. Try again.");
  }
}

/** A waiting ask's Send back, with the reason the asker reads. A person's act; no tool. */
export async function sendBackMenuAskAction(domainId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackSiteMenuAsk(getDb(), await requireActionUser(), domainOf(domainId), form.get("reason"));
    if ("error" in done) return done;
    refresh();
    return { notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}
