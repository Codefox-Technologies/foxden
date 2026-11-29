import type { Meeting } from "./types";

/**
 * Emailing a copy of a meeting's notes is switched off, for everyone and every
 * recipient (product owner: notes never leave by email, above all
 * to people outside the workspace). Both doors that used to send a copy, the
 * meeting's "Email notes" action (`POST /api/meetings/[id]/email`) and the MCP
 * tool `email_meeting_notes`, land here and are refused. The route and the tool
 * name stay so an old client or a cached tools/list gets a clear answer rather
 * than a 404 or an unknown tool.
 *
 * Giving someone the meeting is sharing (the access ladder, `sharedWith`, a
 * link), which keeps the notes behind the signed-in meeting view. The only
 * email that still carries notes is the opt-in recap (lib/recap-email.ts),
 * which goes to the workspace's own active members and nobody else, and
 * `sendMeetingShareEmail` refuses any other kind of send that carries content.
 */

export const MAX_RECIPIENTS = 20;
export const MAX_MESSAGE_LEN = 2000;

export const EMAIL_NOTES_DISABLED =
  "Emailing meeting notes is turned off. Notes are never sent by email; share the meeting " +
  "with the person instead, so they open it signed in.";

export interface EmailNotesRequest {
  recipients?: unknown;
  include?: unknown;
  message?: unknown;
}

export type EmailNotesResult = {
  ok: false;
  status: 403;
  reason: "disabled";
  error: string;
};

interface Sender {
  userId: string;
  orgId: string;
  email: string;
}

export async function emailMeetingNotes(
  _sender: Sender,
  _meeting: Meeting,
  _body: EmailNotesRequest,
  _onlyTo?: ReadonlySet<string>
): Promise<EmailNotesResult> {
  return { ok: false, status: 403, reason: "disabled", error: EMAIL_NOTES_DISABLED };
}
