import type { OutsideShareKind } from "@codefox/shared/contracts/outside-shares.ts";
import type { NotRead, SharedOutside } from "@/modules/outside-shares/service";

/** The Shared outside page's words for what a product answered. */

export const NOT_READ_WORDS: Record<NotRead, string> = {
  not_installed: "Not installed on this server.",
  not_connected: "Not connected to Admin.",
  too_old: "Update it, then what it shares can be read.",
  no_answer: "It did not answer. Try again in a minute.",
};

/** A kind's name, what a private one is called (its title never leaves its app), and what Stop does there. */
export const KIND_WORDS: Record<OutsideShareKind, { name: string; unnamed: string; stop: string; confirm: string }> = {
  meeting_link: { name: "Meeting link", unnamed: "A private meeting", stop: "Stop link", confirm: "Stop this meeting's link?\n\nNobody who has the link can open the meeting any more. Its owner can make a new link in Arctic." },
  room: { name: "Room", unnamed: "A room in a private space", stop: "Close room", confirm: "Close this room?\n\nEvery link to it says the room has closed. Publishing it again in Library opens them as they were." },
  page_link: { name: "Link to a page or document", unnamed: "A private page or document", stop: "Stop link", confirm: "Stop this link?\n\nNobody outside can open it any more. Whoever shared it can share it again in its app." },
  signature_request: { name: "Signature request", unnamed: "A private document", stop: "Void request", confirm: "Void this signature request?\n\nNobody can sign it any more, and Corsac tells the people who were asked by email. A voided document cannot be sent again." },
  public_form: { name: "Public form", unnamed: "A form", stop: "Close form", confirm: "Close this form?\n\nIt takes no new answers. It can be reopened in Pampas." },
  partner_access: { name: "Partner portal access", unnamed: "A partner", stop: "Stop access", confirm: "Stop this partner's portal access?\n\nEverybody of this partner is signed out and can no longer sign in. Each person can be let back in on the partner's page in Fennec." },
  client_door: { name: "Somebody at a client", unnamed: "Somebody at a client", stop: "Shut out", confirm: "Shut this person out?\n\nThey are signed out at once, and the rooms and pages shared with their address stop opening for them. They can be let in again on the client's page in Fennec; a room or page has to be shared with them again." },
  client_portal: { name: "Client portal access", unnamed: "A client", stop: "Stop access", confirm: "Stop this client's portal access?\n\nThey are signed out and can no longer sign in." },
  board_link: { name: "Public link to a board", unnamed: "A private board", stop: "Stop link", confirm: "Stop this link?\n\nNobody who has the link can open the board any more." },
  public_page: { name: "Public page", unnamed: "A page", stop: "Unpublish", confirm: "Unpublish this page?\n\nIts address stops answering. It can be published again in its app." },
};

export const titleOf = (entry: Pick<SharedOutside, "title" | "kind">): string => entry.title ?? KIND_WORDS[entry.kind].unnamed;

/** What pressing Stop asks first. Only Pampas reopens a form from its own page, so another app's form is not promised that. */
export const stopQuestion = ({ app, kind }: Pick<SharedOutside, "app" | "kind">): string => (kind === "public_form" && app !== "pampas" ? "Close this form?\n\nIt takes no new answers here." : KIND_WORDS[kind].confirm);

/** Who can open it: anyone holding the link, or a number of named people. */
export const audienceWords = (people: number | null): string => (people === null ? "Anyone with the link" : people === 1 ? "1 person" : `${people.toLocaleString("en-GB")} people`);
