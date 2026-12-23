import { getDb } from "./db";

export async function itemsOnBoard(meetingId: string): Promise<Set<string>> {
  const rows = await getDb()!<{ item_id: string }[]>`select item_id from meeting_work where meeting_id = ${meetingId}`;
  return new Set(rows.map((r) => r.item_id));
}

/** As `<meeting>:<item>`, with its owner and its day. */
export async function carriedOnBoards(): Promise<Set<string>> {
  const rows = await getDb()!<{ meeting_id: string; item_id: string }[]>`select meeting_id, item_id from meeting_work where carried`;
  return new Set(rows.map((r) => `${r.meeting_id}:${r.item_id}`));
}
