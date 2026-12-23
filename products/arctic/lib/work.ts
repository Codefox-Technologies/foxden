import "server-only";
import { recordPath } from "@codefox/shared/contracts/suite-graph.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { arcticSechuraShape, pairedPeer } from "@codefox/shared/env";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { WORK_TITLE_MAX, workMake, workPlaces, type WorkPlaces } from "@codefox/shared/suite/work-messages.ts";
import type { SessionCtx } from "./auth";
import { appBase } from "./deployment";
import { getDb, getMeeting } from "./db";
import { fennecCompanyIds } from "./fennec-people";
import { publish } from "./live";
import { playgroundOn } from "./playground";
import { resolveReader } from "./suite-read";
import { inTurn, saveTick } from "./today";
import type { Meeting } from "./types";

/**
 * `meeting_work` keeps which item became which record. A private meeting's words leave it only by that
 * person's press, and the link back carries the meeting's id, never its title.
 */
export type MeetingWork = { linked: boolean; items: Record<string, { url: string }> };
export type WorkRefusal = { status: number; error: string };
type Options = { fetchImpl?: typeof fetch };
type Reader = Pick<SessionCtx, "userId" | "orgId" | "email" | "role">;

const PLACES_MS = 3_000;
const MAKE_MS = 10_000;
export const WORK_ITEMS_AT_ONCE = 30;

/** Null while there is none the suite would have made. */
export const workSecret = (): string | null => arcticSechuraShape.ARCTIC_SECHURA_SECRET.safeParse(process.env.ARCTIC_SECHURA_SECRET?.trim() || undefined).data ?? null;

function sechuraPeer(): Peer | null {
  // One Sechura would answer for every stranger's workspace.
  if (playgroundOn()) return null;
  return pairedPeer("sechura", "ARCTIC_SECHURA_SECRET", { ...process.env, ARCTIC_SECHURA_SECRET: workSecret() ?? undefined });
}

async function ask<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, timeoutMs: number, opts: Options): Promise<Answer | null> {
  const peer = sechuraPeer();
  if (!peer) return null;
  const said = await suiteCall(message, data, { from: "recall", to: "sechura", peer, timeoutMs, fetchImpl: opts.fetchImpl });
  return said.ok ? said.data : null;
}

const GONE: WorkRefusal = { status: 404, error: "Not found" };
const SILENT: WorkRefusal = { status: 502, error: "Work did not answer. Try again in a moment." };
const NO_PLACE: WorkRefusal = { status: 403, error: "You have no place in Work yet. An Owner can give you one." };
const NO_BOARD: WorkRefusal = { status: 409, error: "That board does not take this. Choose another." };
export const refused = (answer: object): answer is WorkRefusal => "error" in answer;

const open = (ctx: Reader, id: string) => getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);

async function urlsOf(meetingId: string): Promise<Map<string, string>> {
  const rows = await getDb()!<{ item_id: string; url: string }[]>`select item_id, url from meeting_work where meeting_id = ${meetingId}`;
  return new Map(rows.map((r) => [r.item_id, r.url]));
}

export async function workOfMeeting(ctx: Reader, id: string): Promise<MeetingWork | WorkRefusal> {
  if (!(await open(ctx, id))) return GONE;
  const items = await urlsOf(id);
  return { linked: !!sechuraPeer(), items: Object.fromEntries([...items].map(([item, url]) => [item, { url }])) };
}

/** The client's own first, by who was invited and by their company in Fennec. */
export async function placesForMeeting(ctx: Reader, id: string, opts: Options = {}): Promise<Extract<WorkPlaces, { state: "found" }> | WorkRefusal> {
  const meeting = await open(ctx, id);
  if (!meeting) return GONE;
  const emails = [...new Set((meeting.invitedAttendees ?? []).filter((a) => !a.isOrgMember).map((a) => a.email.trim().toLowerCase()))].slice(0, 50);
  const companyIds = emails.length ? (await fennecCompanyIds(ctx.email, emails, opts)).slice(0, 50) : [];
  const answer = await ask(workPlaces, { viewerEmail: ctx.email, client: { emails, companyIds } }, PLACES_MS, opts);
  if (!answer) return SILENT;
  return answer.state === "found" ? answer : NO_PLACE;
}

/** In the meeting's order. One already on a board stays where it is. */
export async function putOnBoard(ctx: Reader, id: string, input: { boardId: string; itemIds: readonly string[] }, opts: Options = {}): Promise<{ added: number } | WorkRefusal> {
  const meeting = await open(ctx, id);
  if (!meeting) return GONE;
  const already = await urlsOf(id);
  const wanted = (meeting.summary?.actionItems ?? []).filter((a) => input.itemIds.includes(a.id) && !a.done && a.text?.trim() && !already.has(a.id)).slice(0, WORK_ITEMS_AT_ONCE);
  const source = { id, url: linkTo(meeting) };
  let added = 0;
  for (const item of wanted) {
    const text = item.text.trim();
    const answer = await ask(workMake, {
      viewerEmail: ctx.email, boardId: input.boardId, source, key: item.id,
      title: text.slice(0, WORK_TITLE_MAX), details: text.length > WORK_TITLE_MAX ? text.slice(0, 5_000) : "",
      owner: item.owner?.trim() || item.ownerEmail ? { name: (item.owner?.trim() || item.ownerEmail!).slice(0, 200), email: item.ownerEmail?.trim().toLowerCase() || null } : null,
      due: item.due ?? null,
    }, MAKE_MS, opts);
    // Those made stay made: the same press again goes on from here and makes none twice.
    if (!answer || (answer.state === "made" && !onSechura(answer.item.url))) return SILENT;
    if (answer.state !== "made") return answer.state === "no_access" ? NO_PLACE : NO_BOARD;
    const carried = !!item.due && answer.item.due === item.due && answer.item.people.length > 0;
    await getDb()!`
      insert into meeting_work (meeting_id, item_id, record_id, url, made_by, carried)
      values (${id}, ${item.id}, ${answer.item.id}, ${answer.item.url}, ${ctx.userId}, ${carried}) on conflict do nothing`;
    added++;
  }
  if (added) publish(ctx.orgId, { topic: "meeting", id });
  return { added };
}

/** By id alone: a slug says the title, and a private meeting's is not the board's to read. */
function linkTo(meeting: Pick<Meeting, "id">): string {
  return `${appBase()}${recordPath({ app: "recall", type: "meeting", id: meeting.id }) ?? "/"}`;
}

function onSechura(url: string): boolean {
  const peer = sechuraPeer();
  return !!peer && URL.canParse(url) && new URL(url).origin === new URL(peer.origin).origin;
}

/**
 * Saved as whoever put it there, else as the meeting's owner. An item since removed, or a meeting neither may
 * open now, is left alone.
 */
export async function noteItemFinished(said: { sourceId: string; itemId: string; done: boolean }): Promise<{ state: "noted" | "unknown" }> {
  const [row] = await getDb()!<{ item_id: string; made_by: string; owner: string | null }[]>`
    select w.item_id, w.made_by, m.created_by as owner from meeting_work w join meetings m on m.id = w.meeting_id
    where w.meeting_id = ${said.sourceId} and w.record_id = ${said.itemId}`;
  if (!row) return { state: "unknown" };
  return inTurn(said.sourceId, async () => {
    for (const userId of new Set([row.made_by, row.owner])) {
      const me = userId ? await resolveReader(userId) : null;
      const item = me && (await open(me, said.sourceId))?.summary?.actionItems.find((a) => a.id === row.item_id);
      if (!me || !item) continue;
      if (!!item.done !== said.done) await saveTick(me, said.sourceId, row.item_id, said.done);
      return { state: "noted" };
    }
    return { state: "unknown" };
  });
}
