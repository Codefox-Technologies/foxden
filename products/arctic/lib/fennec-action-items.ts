import { exportableEmail } from "@codefox/shared/contracts/events.ts";
import { visibilityOf, type Meeting } from "@/lib/types";

/**
 * Only a meeting the push would hand Fennec: shared with the whole org, with notes. Anything else is answered
 * as if it were not there.
 */
export function actionItemsForFennec(meeting: Meeting | null | undefined, onBoards: ReadonlySet<string> = new Set()) {
  if (!meeting || !meeting.summary || visibilityOf(meeting) !== "org") return null;
  return (meeting.summary.actionItems ?? [])
    .filter((item) => typeof item?.text === "string" && item.text.trim())
    .slice(0, 50)
    .map((item) => ({
      text: item.text.slice(0, 1000),
      owner: item.owner?.trim().slice(0, 200) || null,
      ownerEmail: exportableEmail(item.ownerEmail),
      done: item.done === true,
      ...(onBoards.has(item.id) ? { onBoard: true } : {}),
      due: item.due && /^\d{4}-\d{2}-\d{2}$/.test(item.due) ? item.due : null,
    }));
}

/** `onBoards`: which items are on a work board. */
export async function actionItemsOf(
  meetingIds: readonly string[],
  load: (id: string) => Promise<Meeting | null | undefined>,
  onBoards: (id: string) => Promise<ReadonlySet<string>> = async () => new Set(),
) {
  const meetings = [];
  for (const meetingId of new Set(meetingIds)) {
    const items = actionItemsForFennec(await load(meetingId).catch(() => null), await onBoards(meetingId).catch(() => new Set<string>()));
    if (items) meetings.push({ meetingId, items });
  }
  return { meetings };
}
