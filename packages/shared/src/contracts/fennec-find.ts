/**
 * Links to a Fennec record by another app's own id, which Fennec resolves on click with that person's own session.
 * The other app cannot know the Fennec id: the webhook is answered before the record is filed. Never show a row
 * the person could not open on their own.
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

/** On Pampas' origin: the response a Fennec lead came from. Null for an id Pampas would not have made. */
export function pampasFennecResponsePath(responseId: string): string | null {
  return ID.test(responseId) ? `/from/fennec/responses/${responseId}` : null;
}

/** For the routes behind these paths to check ids the same way. */
export function isFindableId(id: string): boolean {
  return ID.test(id);
}
