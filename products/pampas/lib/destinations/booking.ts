import { eq } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { BOOKING_LINK_REF_PARAM } from "@codefox/shared/contracts/arctic-fennec.ts";
import { responseBookingRef } from "@codefox/shared/contracts/response-booking.ts";
import { bookingLinks } from "@codefox/shared/suite/app-messages.ts";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { answers, responses } from "@/lib/db/schema";
import { leadContact } from "./fennec";
import { leadRefusal } from "./leads";
import { serverPairing } from "./pairing";
import { fennecDestination } from "./service";

/**
 * A form that ends on picking a time. The thank-you screen sends people on to a booking link in Arctic, and when their
 * response becomes a lead by itself, the link says so (`@codefox/shared/contracts/response-booking.ts`): they type
 * nothing twice, and the meeting is on that lead in Fennec. Pampas and Arctic share no secret; Fennec knows both.
 */

export interface BookingChoice {
  url: string;
  title: string;
  durationMin: number;
}

/** This person's own booking links, while somebody could book with them; none when anything on the way is missing or silent. */
export async function bookingChoices(email: string, fetchImpl?: typeof fetch): Promise<BookingChoice[]> {
  const pairing = serverPairing(env());
  if (!pairing || !arcticOrigin()) return [];
  const said = await suiteCall(bookingLinks, { email }, { from: "pampas", to: "fennec", peer: { origin: pairing.baseUrl, secret: pairing.secret }, timeoutMs: 6_000, fetchImpl });
  return said.ok && said.data.state === "ready" ? said.data.links.filter((link) => isBookingLink(link.url)) : [];
}

const arcticOrigin = () => originFor("recall", process.env);

function isBookingLink(url: string): boolean {
  const origin = arcticOrigin();
  if (!origin || !URL.canParse(url)) return false;
  const at = new URL(url);
  return at.origin === new URL(origin).origin && /^(\/[\w-]+)?\/b\/[\w-]+$/.test(at.pathname);
}

/** The address a finished form sends somebody on to, saying who they are when it is a booking link and Fennec will know. */
export async function withBookingRef(url: string, responseId: string): Promise<string> {
  const pairing = isBookingLink(url) ? serverPairing(env()) : null;
  if (!pairing) return url;
  const [response] = await db.select().from(responses).where(eq(responses.id, responseId)).limit(1);
  if (!response || leadRefusal(response)) return url;
  const target = await fennecDestination(response.formId);
  if (!target?.destination.enabled || target.config.onlyWhenAsked) return url;
  const given = await db.select().from(answers).where(eq(answers.responseId, responseId));
  // An invitation needs an address: somebody who left only a phone number is asked for one.
  const ref = leadContact(target.config.mapping, given, response.verifiedEmail)?.email ? responseBookingRef(responseId, pairing.secret) : null;
  if (!ref) return url;
  const to = new URL(url);
  to.searchParams.set(BOOKING_LINK_REF_PARAM, ref);
  return to.href;
}
