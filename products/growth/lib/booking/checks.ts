import { inArray } from "drizzle-orm";
import { users } from "@/lib/db/schema";
import type { EmailCheck } from "@/lib/design/checks";
import { mergeFieldsOf } from "@/lib/design/document";
import { bookingPageOf } from "./http";
import { bookingOn } from "./people";
import { BOOKING_WORDS } from "./words";

/**
 * "Before it goes" for an email that holds a booking link: it stops while Arctic is not linked, a link names nobody
 * here, or the person named has no booking page. Arctic not answering is only advice: the link is resolved when a
 * reader opens it. An email with no booking link never asks Arctic.
 */
export const bookingLinkCheck: EmailCheck = async (dbx, input) => {
  const members = new Set<string>();
  for (const b of input.document.blocks) for (const f of mergeFieldsOf(b)) if (f.field === "booking_link") members.add(f.key ?? "");
  if (members.size === 0) return { blocking: [], advice: [] };
  if (!bookingOn()) return { blocking: [BOOKING_WORDS.notLinked], advice: [] };
  const blocking: string[] = [];
  const advice: string[] = [];
  const ids = [...members].filter(Boolean);
  const people = ids.length ? await dbx.select({ id: users.id, name: users.name, email: users.email, kind: users.kind }).from(users).where(inArray(users.id, ids)) : [];
  if ([...members].some((id) => !people.some((p) => p.id === id && p.kind === "person"))) blocking.push(BOOKING_WORDS.noPerson);
  for (const p of people.filter((x) => x.kind === "person")) {
    const page = await bookingPageOf(p.email);
    if (page === "off") blocking.push(BOOKING_WORDS.notLinked);
    else if (page === "wait") advice.push(BOOKING_WORDS.notReached);
    else if (!page.url) blocking.push(BOOKING_WORDS.noPage(p.name));
  }
  return { blocking: [...new Set(blocking)], advice: [...new Set(advice)] };
};
