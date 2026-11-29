/**
 * Fennec pages that find the record another suite app made, by that app's own id. Pampas and Arctic
 * cannot know the Fennec id: Fennec answers their webhook before its worker files the lead or matches the meeting.
 * So they link to one of these paths on Fennec's origin, and Fennec resolves it when a person clicks, with that
 * person's own session, then redirects to the record (or says it is not filed yet). No secret, no callback, and no
 * row is shown that the person could not open on their own. Dependency-free, like `registry.ts`.
 */

/** A safe id for a path segment: the ids these apps mint, nothing that could be another address. */
const ID = /^[A-Za-z0-9_-]{1,120}$/;

/** On Fennec's origin: the record an Arctic meeting was filed on. Null for an id Arctic would not have made. */
export function fennecArcticMeetingPath(meetingId: string): string | null {
  return ID.test(meetingId) ? `/from/arctic/meetings/${meetingId}` : null;
}

/** On Fennec's origin: the lead a Pampas response became. Null for an id Pampas would not have made. */
export function fennecPampasResponsePath(responseId: string): string | null {
  return ID.test(responseId) ? `/from/pampas/responses/${responseId}` : null;
}

/** The id pattern both paths accept, for Fennec's routes to check the same way. */
export function isFindableId(id: string): boolean {
  return ID.test(id);
}
