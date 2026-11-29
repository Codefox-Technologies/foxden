"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { getDb } from "@/lib/db/client";
import { roomEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { reportFrame } from "@/lib/artifacts/frames";
import { passStepIn, roomPath, VISIT_COOKIE, type CookieToSet } from "@/lib/outsiders/session";
import { checkCodeIn, normaliseAddress } from "@/lib/outsiders/verify";
import { itemById } from "@/lib/rooms/deliver";
import { roomFrame } from "@/lib/rooms/frames";
import { joinRoom } from "@/lib/rooms/invitees";
import { rememberJoiner } from "@/lib/rooms/returning";
import { openVisit, requestJoinCode, requestVisitCode, visitRoom } from "@/lib/rooms/visitor";
import type { FrameAnswer } from "@/components/artifacts/actions";

/**
 * A room link's steps (lib/rooms/visitor.ts), as the person holding it takes them: a code to their own
 * address when the room asks for one on every visit, or, on a join link, their address and name to invite
 * themselves. Each reads the link again and refuses one that has stopped; nothing here reads a member's
 * session (the proxy took it off). A passed step sets the visit's cookie on the invitee's own path and
 * reloads the page it was asked on.
 */

type CodeState = ActionState<{ sentTo?: string }>;
const GONE = "This link no longer works.";

const visitToken = async () => (await cookies()).get(VISIT_COOKIE)?.value;
const setVisit = async (c: CookieToSet) => (await cookies()).set(c.name, c.value, c.options);
/** Where to go back to after a step: this link's own pages only. */
const backTo = (token: string, back: string) => (back.startsWith(`${roomPath(token)}/`) && !back.includes("//") ? back : `${roomPath(token)}/`);

/** Sends a code to the invitee's own address (the room asks on every visit). */
export async function roomRequestCodeAction(token: string, _prev: CodeState, _form: FormData): Promise<CodeState> {
  try {
    const db = getDb();
    const v = await visitRoom(db, token, await visitToken());
    if (v.step !== "verify") return { error: GONE };
    const asked = await requestVisitCode(db, v);
    if (!asked.ok) return { error: asked.message };
    return { ok: true, sentTo: v.masked, notice: "A code is on its way to your email." };
  } catch (err) {
    return actionError(err, "Could not send a code.");
  }
}

export async function roomCheckCodeAction(token: string, back: string, _prev: CodeState, form: FormData): Promise<CodeState> {
  let passed = false;
  try {
    const db = getDb();
    const v = await visitRoom(db, token, await visitToken());
    if (v.step !== "verify") return { error: GONE };
    const scope = { kind: "room" as const, roomId: v.room.id, inviteeId: v.invitee.id, organisationId: v.room.organisationId };
    const checked = await checkCodeIn(db, scope, v.invitee.email, String(form.get("code") ?? ""));
    if (!checked.ok) return { error: checked.message, sentTo: v.masked };
    await setVisit(await passStepIn(db, scope, roomPath(token), await visitToken(), { email: checked.email }));
    await db.insert(roomEvents).values({ id: newId("rev"), organisationId: v.room.organisationId, roomId: v.room.id, inviteeId: v.invitee.id, kind: "verified" });
    passed = true;
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
  if (passed) redirect(backTo(token, back));
  return {};
}

type JoinState = ActionState<{ sentTo?: string; name?: string }>;

/** On a join link: a code to the address given, when an allowed domain covers it. */
export async function joinRequestCodeAction(token: string, _prev: JoinState, form: FormData): Promise<JoinState> {
  try {
    const db = getDb();
    const v = await visitRoom(db, token, undefined);
    if (v.step !== "join") return { error: GONE };
    const address = normaliseAddress(String(form.get("email") ?? ""));
    if (!address) return { error: "Enter your work email address." };
    const name = String(form.get("name") ?? "").trim().slice(0, 120);
    if (!name) return { error: "Enter your name." };
    // Refused for an open room, a blocked domain and a domain not allowed, in one sentence (lib/rooms/visitor.ts).
    const asked = await requestJoinCode(db, v, address);
    if (!asked.ok) return { error: asked.message };
    return { ok: true, sentTo: asked.email, name, notice: `A code is on its way to ${asked.email}.` };
  } catch (err) {
    return actionError(err, "Could not send a code.");
  }
}

/**
 * On an open room link (0090): the visitor says who they are and goes in at a link of their own. No code is sent,
 * so the address is as they gave it (the room's people list says so), and nothing is mailed to it. An address that
 * is already in the room is refused in the one sentence every refusal here gets; this browser is given a reference
 * of its own to come back by (lib/rooms/returning.ts).
 */
export async function joinOpenAction(token: string, _prev: JoinState, form: FormData): Promise<JoinState> {
  let to: string | null = null;
  try {
    const db = getDb();
    const v = await visitRoom(db, token, undefined);
    if (v.step !== "join" || !v.open) return { error: GONE };
    const name = String(form.get("name") ?? "").trim().slice(0, 120);
    if (!name) return { error: "Enter your name." };
    const address = normaliseAddress(String(form.get("email") ?? ""));
    if (!address) return { error: "Enter your email address." };
    const joined = await db.transaction(async (tx) => {
      const j = await joinRoom(tx, v.room, address, name, new Date(), "open");
      // What brings them back is this browser's own reference, at the room's link: never the address they typed.
      return j.ok ? { ...j, remember: await rememberJoiner(tx, v.room, j.invitee, token) } : j;
    });
    if (!joined.ok) return { error: joined.message, name };
    await setVisit(joined.remember);
    to = `${roomPath(joined.token)}/`;
  } catch (err) {
    return actionError(err, "Could not open the room.");
  }
  redirect(to);
}

export async function joinCheckCodeAction(token: string, _prev: JoinState, form: FormData): Promise<JoinState> {
  let to: string | null = null;
  try {
    const db = getDb();
    const v = await visitRoom(db, token, undefined);
    if (v.step !== "join") return { error: GONE };
    const address = String(form.get("email") ?? "");
    const name = String(form.get("name") ?? "");
    const checked = await checkCodeIn(db, { kind: "room", roomId: v.room.id, inviteeId: null, organisationId: v.room.organisationId }, address, String(form.get("code") ?? ""));
    if (!checked.ok) return { error: checked.message, sentTo: address, name };
    const joined = await db.transaction(async (tx) => {
      const j = await joinRoom(tx, v.room, checked.email, name);
      if (j.ok) await setVisit(await passStepIn(tx, { kind: "room", roomId: v.room.id, inviteeId: j.invitee.id, organisationId: v.room.organisationId }, roomPath(j.token), undefined, { email: checked.email }));
      return j;
    });
    if (!joined.ok) return { error: joined.message, sentTo: address, name };
    to = `${roomPath(joined.token)}/`;
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
  redirect(to);
}

/** A frame for the artifact this item serves, once the link's steps are passed (lib/rooms/frames.ts). */
export async function roomFrameAction(token: string, itemId: string): Promise<FrameAnswer> {
  try {
    const db = getDb();
    const v = await openVisit(db, token, await visitToken());
    if (!v) return { error: GONE };
    const item = await itemById(db, v.room, itemId);
    if (!item) return { error: GONE };
    return await roomFrame(db, v.room, v.reader, item);
  } catch (err) {
    return actionError(err, "Could not show it.");
  }
}

/** A frame that tried to leave, reported by the room's page: written down and the room's owner told. A visitor's report never changes how the version is served to anyone (lib/artifacts/frames.ts). */
export async function roomReportFrameAction(token: string, frameToken: string): Promise<void> {
  if (await openVisit(getDb(), token, await visitToken())) await reportFrame(getDb(), frameToken, null);
}
