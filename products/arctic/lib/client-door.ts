import "server-only";
import { DOOR_HOLDS_MAX, type DoorHolds, type DoorHoldsAnswer, type DoorOpen, type DoorOpenAnswer } from "@codefox/shared/suite/client-door-messages.ts";
import { formatDate } from "@codefox/shared/format";
import { libraryDestination } from "./crm-notify";
import { getDb } from "./db";
import { appBase } from "./deployment";
import { playgroundOn } from "./playground";
import { visibilityOf, type Meeting } from "./types";

/**
 * Meeting notes at the client door Library keeps. A meeting is shown to somebody there only when all of these hold: its
 * owner made its link and ticked that the invited clients see it too, the link is live, they were invited at the address
 * a code has reached and did not decline, and the meeting is not at Only you. Being invited alone shows nobody anything.
 */

/** Whom the owner would be showing it to, by name; empty where the choice is not offered. */
export function clientsInvited(meeting: Pick<Meeting, "visibility" | "invitedAttendees">): string[] {
  if (!libraryDestination() || visibilityOf(meeting) === "private") return [];
  return (meeting.invitedAttendees ?? []).filter((a) => !a.isOrgMember && a.responseStatus !== "declined").map((a) => a.displayName?.trim() || a.email);
}

interface Row {
  id: string;
  token: string;
  title: string | null;
  started_at: string;
}

async function shownTo(email: string, meetingId?: string): Promise<Row[]> {
  const db = getDb();
  if (!db || playgroundOn()) return [];
  return db<Row[]>`
    select m.id, l.token, m.data ->> 'title' as title, m.started_at
      from meeting_share_links l join meetings m on m.id = l.meeting_id
     where l.for_clients and (l.expires_at is null or l.expires_at > arctic_now())
       and m.visibility <> 'private'
       and exists (select 1 from jsonb_array_elements(arctic_arr(m.data -> 'invitedAttendees')) a
                    where lower(a ->> 'email') = ${email} and coalesce(a ->> 'responseStatus', '') <> 'declined' and coalesce(a ->> 'isOrgMember', 'false') <> 'true')
       ${meetingId ? db`and m.id = ${meetingId}` : db``}
     order by m.started_at desc, m.id
     limit ${DOOR_HOLDS_MAX}`;
}

export async function heldForClient({ email }: DoorHolds): Promise<DoorHoldsAnswer> {
  const rows = await shownTo(email);
  return { waiting: [], shared: rows.map((m) => ({ id: m.id, title: m.title?.slice(0, 300) || "Untitled meeting", detail: Number.isNaN(Date.parse(m.started_at)) ? null : formatDate(new Date(m.started_at), { timeZone: "UTC" }) })) };
}

export async function openForClient(ask: DoorOpen): Promise<DoorOpenAnswer> {
  const [row] = ask.what === "shared" ? await shownTo(ask.email, ask.id) : [];
  const base = appBase();
  return row && base ? { state: "open", url: `${base}/s/${row.token}` } : { state: "gone" };
}
