import { placeName } from "@codefox/shared/apps/places.ts";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";

/** What the menus call Fennec, and so what every screen here calls it. */
export const CUSTOMERS = placeName("fennec", "Fennec");

/** A destination's or a delivery's code, in words. A code this list does not know is returned as it is. */
export function humanError(code: string): string {
  switch (code) {
    case "webhook_url_blocked":
      return "Private and local addresses are blocked on this server.";
    case "pairing_required":
      return `Pair ${CUSTOMERS} in Settings first.`;
    case "not_found":
      return "This destination no longer exists. Reload the page.";
    case "not_testable":
      return `Only webhook and ${CUSTOMERS} destinations can be tested.`;
    case "unreachable":
      return "The endpoint could not be reached.";
    case "fennec_no_email":
      return "Not sent: there is no email and no phone number to reach the person by.";
    case "fennec_email_required":
      return `Map a form field to Email or to Phone. ${CUSTOMERS} files each lead by one of them.`;
    case "not_replayable":
      return "This delivery can no longer be replayed.";
    case "auto_reply_unavailable":
      return "Not sent: this form has no captcha. Without one a robot could make it email strangers, so only people who prove their email with a code get a reply.";
    case "auto_reply_no_address":
      return "Not sent: the person left no usable email address.";
    case "auto_reply_limited":
      return "Not sent: this address already had a reply from this form in the last hour.";
    case "email_limited":
      return "Not sent yet: this server reached its limit of emails for the day.";
    case "test_mode":
      return "Not sent: a test answer never becomes a lead or a record, and never gets a reply.";
    case "fennec_nothing_to_annotate":
      return "Nothing to send: this response never became a lead.";
    case "fennec pairing missing":
      return `${CUSTOMERS} is not connected to this server.`;
    case "destination disabled":
      return "Not sent: this destination was off.";
    case "receiver gone (410)":
      return "The receiver answered that this address is gone.";
    case "response deleted":
      return "Not sent: the response was deleted first.";
    case "lead_not_submitted":
      return "Only a submitted response can become a lead.";
    case "lead_held":
      return "This response is held as suspected spam. Accept it first.";
    case "lead_no_contact":
      return "This person left no email and no phone number.";
    case "growth_consent_yes_no":
      return "Choose a yes or no field for the agreement: its words are what the person agrees to.";
    case "growth_not_linked":
      return "Swift is not linked to this server.";
    case "growth_not_agreed":
      return "Not sent: the person did not tick the agreement.";
    case "growth_unknown_form":
      return "Swift no longer has the form this destination names. Choose another.";
    case "growth_archived_form":
      return "The Swift form this destination names is archived.";
    case "growth_no_email":
      return "Not sent: the response has no usable email address.";
    case "growth_no_wording":
      return "Not sent: the agreement field has no words.";
    case "growth_paired_elsewhere":
      return "Another Pampas form is that Swift survey already. Choose another, or make a new one in Swift.";
    case "growth_unknown_survey":
      return "Swift no longer has the survey this destination names. Choose another.";
    case "growth_archived_survey":
      return "The Swift survey this destination names is archived.";
    case "growth_unavailable":
      return "Swift did not answer. Try again in a minute.";
    case "sechura_not_linked":
      return "Sechura is not linked to this server.";
    case "sechura_unavailable":
      return "Sechura did not answer. Try again in a minute.";
    case "sechura_needs_person":
      return "A board is connected by a person who can add records to it. Sign in and connect it yourself.";
    case "sechura_viewer_no_access":
      return "You do not have access to Sechura, so you cannot connect a board.";
    case "sechura_board_unavailable":
      return "That board is not there, or you cannot add records to it. Choose another.";
    case "sechura_board_blocked":
      return "This board requires a field that no form can fill. Make that field optional in Sechura first.";
    case "sechura_mapping":
      return "A question is matched to a field it cannot fill. Check the matches and try again.";
    case "sechura_required_unmapped":
      return "Match a question to every field the board requires.";
    case "sechura_no_access":
      return "No record was made: the person who connected the board no longer has access to Sechura. Someone who can add records to it should open this destination and save it again.";
    case "sechura_board_gone":
      return "No record was made: the board is gone, or the person who connected it can no longer add records to it. Someone who can should open this destination and save it again.";
    case "sechura_required":
      return "No record was made: the board requires a field this response has no usable answer for.";
    case "sechura_invalid":
      return "No record was made: the board refused it. Check this destination's matches against the board's fields.";
    case "sechura_files_pending":
      return "The record is made, and Sechura is still waiting for one of its files.";
    case "sechura_nothing_to_note":
      return "Nothing to send: this response never became a record.";
    case "sechura link missing":
      return "Sechura is not linked to this server.";
    case "invalid":
      return "Some settings are invalid. Check the fields and try again.";
    default:
      return code;
  }
}

/** The errors that end a delivery although its status is `failed`: nothing tries it again by itself. */
const ENDED = new Set(["auto_reply_no_address", "auto_reply_limited", "fennec_no_email", "destination disabled", "receiver gone (410)"]);

/** Whether a delivery that did not go out is tried again without anybody pressing anything. */
export function isRetrying(delivery: { status: string; lastError: string | null }): boolean {
  return delivery.status === "failed" && !ENDED.has(delivery.lastError ?? "");
}

/** What `error` stored on a delivery means to a person: who did not take it, and why. The raw words are the server log's. */
function failure(error: string, statusCode: number | null, receiver: string): string {
  const known = humanError(error);
  if (known !== error || error === MAIL_OFF_COPY) return known;
  const Receiver = receiver.charAt(0).toUpperCase() + receiver.slice(1);
  if (statusCode === 401 || statusCode === 403) return `${Receiver} refused it: the secret the two share does not match.`;
  if (statusCode === 429) return `${Receiver} is getting too many requests at once.`;
  if (statusCode !== null) return `${Receiver} answered with an error (${statusCode}).`;
  if (/did not resolve/.test(error)) return `${Receiver}'s address could not be found.`;
  if (/^outbound /.test(error) && !/timed out/.test(error)) return `This server is not allowed to send to ${receiver}'s address.`;
  if (/ECONN|EHOST|ENET|EPIPE|timed? ?out|socket|network/i.test(error)) return `${Receiver} did not answer.`;
  if (/worker stopped/.test(error)) return "This server stopped while it was sending.";
  return `It did not reach ${receiver}.`;
}

/** Who a kind of destination sends to, as a sentence names it. */
const RECEIVERS: Record<string, string> = {
  webhook: "the webhook",
  fennec: "the Customers app",
  growth: "the Marketing app",
  growth_survey: "the Marketing app",
  sechura: "the Work app",
};

/** Why a delivery did not go out, in one or two plain sentences, or null when it did or is still on its way. */
export function deliveryReason(delivery: { status: string; lastError: string | null; lastStatusCode: number | null; destinationType: string }): string | null {
  if (!delivery.lastError || delivery.status === "delivered") return null;
  const why = failure(delivery.lastError, delivery.lastStatusCode, RECEIVERS[delivery.destinationType] ?? "the mail service");
  return isRetrying(delivery) ? `${why} It is tried again by itself.` : why;
}
