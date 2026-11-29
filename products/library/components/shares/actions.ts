"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { reportFrame } from "@/lib/artifacts/frames";
import { memberShare } from "@/lib/shares/read";
import { shareFrame } from "@/lib/shares/frames";
import { colleagueAddress, createShare, revokeShare, type NewShare } from "@/lib/shares/write";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import type { FrameAnswer } from "@/components/artifacts/actions";

/**
 * The share dialog's and the colleague's view's actions (design §8.4). Each asks for its person itself,
 * and lib/shares decides what they may do: editors share, managers switch outside sharing, a colleague
 * reaches only the share made to them.
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

export type ShareState = ActionState<{ link?: string }>;

/** Days, from the form: blank for none, a whole number from 1 to 3650 otherwise. */
function days(form: FormData): number | null | "invalid" {
  const raw = text(form, "expiresInDays");
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : "invalid";
}

/** Shares the page with a colleague, an address or by a link; a link is answered once, to be copied. */
export async function createShareAction(pageId: string, _prev: ShareState, form: FormData): Promise<ShareState> {
  try {
    const user = await requireActionUser();
    const kind = text(form, "kind");
    const which = text(form, "version");
    const version = which === "latest" ? "latest" : Number(which);
    if (version !== "latest" && !(Number.isInteger(version) && version >= 1)) return { error: "Choose which version to share." };
    const expiresInDays = days(form);
    if (expiresInDays === "invalid") return { error: "An expiry is a whole number of days, up to ten years, or blank for none." };
    let input: NewShare;
    if (kind === "link") input = { kind, version, expiresInDays, password: String(form.get("password") ?? "") || null, verify: form.get("verify") === "on", label: text(form, "label") || null };
    else if (version === "latest") return { error: "A person is shared one version: choose which." };
    else if (kind === "member") input = { kind, email: text(form, "email"), version };
    else if (kind === "email") input = { kind, email: text(form, "email"), version, expiresInDays };
    else return { error: "Choose who to share it with." };
    const made = await createShare(getDb(), viewerOf(user), pageId, input);
    if (!made.ok) return { error: made.message };
    revalidatePath(`/p/${pageId}`);
    if (made.link) return { ok: true, link: made.link, notice: "Link made. Copy it now: it is shown only once." };
    return { ok: true, notice: kind === "email" ? "Shared. The link is on its way by email." : "Shared. They will find it under Shared with me." };
  } catch (err) {
    return actionError(err, "Could not share the page.");
  }
}

/** Before Send names an address as outside the organisation: why it is not (a colleague's), or null. */
export async function colleagueAddressAction(email: string): Promise<string | null> {
  const user = await requireActionUser();
  return colleagueAddress(getDb(), user.organisationId, email);
}

export async function revokeShareAction(pageId: string, shareId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const done = await revokeShare(getDb(), viewerOf(user), shareId);
    if (!done.ok) return { error: done.message };
    revalidatePath(`/p/${pageId}`);
    return { ok: true, notice: "Stopped. It no longer opens." };
  } catch (err) {
    return actionError(err, "Could not stop the share.");
  }
}

/** A frame for an artifact shared with this colleague (lib/shares/frames.ts). */
export async function memberShareFrameAction(shareId: string): Promise<FrameAnswer> {
  try {
    const user = await requireActionUser();
    const share = await memberShare(getDb(), viewerOf(user), shareId);
    if (!share) return { error: "There is no interactive page there that you can open." };
    return await shareFrame(getDb(), share, "app");
  } catch (err) {
    return actionError(err, "Could not show this interactive page.");
  }
}

/** A colleague's frame that tried to leave: written down, and whoever shared the page told (lib/artifacts/frames.ts). A frame served through a share is the share's, so this flags nothing. */
export async function reportMemberShareFrameAction(token: string): Promise<void> {
  await reportFrame(getDb(), token, viewerOf(await requireActionUser()));
}

/** A space's "allow outside sharing" (§8.4), its managers'. */
export async function setOutsideSharingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const on = form.get("on") === "on";
    await setAllowOutsideSharing(getDb(), viewerOf(user), text(form, "spaceId"), on);
    revalidatePath("/", "layout");
    return { ok: true, notice: on ? "Saved. Its editors can share pages outside the organisation." : "Saved. Its pages are shared with colleagues only." };
  } catch (err) {
    return actionError(err, "Could not change the setting.");
  }
}

/** Settings, Email: a test message to the admin asking, through the delivery lane. */
export async function sendTestMailAction(_prev: ActionState): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    if (user.role !== "admin") return { error: "Only a manager sends a test message." };
    if (!mailConfig()) return { error: "Email is not set up on this box." };
    await enqueueDelivery(getDb(), "library.deliver.email.test", { organisationId: user.organisationId, to: user.email }, { idempotencyKey: `test:${user.id}:${Date.now()}` });
    return { ok: true, notice: `Sent to ${user.email}. It should arrive within a minute.` };
  } catch (err) {
    return actionError(err, "Could not send the test message.");
  }
}
