import type { AppId } from "@codefox/shared/contracts/events.ts";
import { answers, refuse, type SuiteAnswer } from "@codefox/shared/suite/door.ts";
import { bookingLinks } from "@codefox/shared/suite/app-messages.ts";
import * as m from "@codefox/shared/suite/fennec-messages.ts";
import { arcticWebhookSecrets, env, features } from "@/config/env";
import { db } from "@/db/client";
import { bookingLinksOf, fileBooking, guestOfBookingRef } from "@/modules/integrations/arctic/booking";
import { calendarChangedInArctic } from "@/modules/integrations/arctic/calendars";
import { findPeopleForArctic } from "@/modules/integrations/arctic/people";
import { contactsFromCape } from "@/modules/integrations/cape/contacts";
import { refusalFromCape } from "@/modules/integrations/cape/do-not-call";
import { leadFromCapeCall } from "@/modules/integrations/cape/lead";
import { contactNumbersForCape, findContactsForCape } from "@/modules/integrations/cape/lookup";
import { findPeopleForCulpeo, leadFromCulpeoChat } from "@/modules/integrations/culpeo/service";
import { worthKnowingFor } from "@/modules/contacts/worth-knowing";
import { callFromCape, roomFromLibrary } from "@/modules/integrations/events";
import { growthAnswers } from "@/modules/integrations/growth/suite-door";
import { sechuraAnswers } from "@/modules/integrations/sechura/suite-door";
import { answerLookup } from "@/modules/library/lookups";
import { libraryOrgId } from "@/modules/library/pair";

/**
 * What Fennec answers the other apps through its suite door (`@codefox/shared/suite/door.ts`): people, companies,
 * deals and leads.
 */

/** The secret Fennec shares with an app, while the two are linked. */
export function sharedSecret(app: AppId): string | string[] | null | undefined {
  switch (app) {
    case "cape":
      return env().CAPE_FENNEC_SECRET;
    case "communications":
      return env().CULPEO_FENNEC_SECRET;
    case "recall":
      return arcticWebhookSecrets();
    // The secret Pampas' leads arrive signed with.
    case "pampas":
      return env().WEBSITE_WEBHOOK_SECRET;
    case "library":
      return features.libraryPair() ? env().LIBRARY_FENNEC_SECRET : null;
    case "growth":
      return env().GROWTH_FENNEC_SECRET;
    case "sechura":
      return env().SECHURA_FENNEC_SECRET;
    default:
      return null;
  }
}

export const peerAnswers: SuiteAnswer[] = [
  answers(m.contactByNumber, ({ e164 }) => findContactsForCape(db, e164)),
  answers(m.contactByEmail, async ({ email, reader, owner }) => ({ matches: await findPeopleForCulpeo(db, email, { reader, owner }) })),
  answers(m.contactsOfMeeting, async ({ reader, emails }) => ({ people: await findPeopleForArctic(db, reader, emails) })),
  answers(m.contactWorthKnowing, async ({ reader, contactIds }) => ({ records: await worthKnowingFor(db, reader, contactIds) })),
  answers(m.contactNumbers, ({ contactId }, from) => contactNumbersForCape(db, contactId, from === "cape" ? "cape" : "culpeo")),
  answers(m.contactsAdd, (ask) => contactsFromCape(db, ask)),
  answers(m.contactRefuseCalls, (ask) => refusalFromCape(db, ask)),
  answers(m.leadFromCall, (ask) => leadFromCapeCall(db, ask)),
  answers(m.leadFromConversation, (ask) => leadFromCulpeoChat(db, ask)),
  // Pampas and Arctic share no secret: Fennec knows both.
  answers(bookingLinks, async ({ email }) => (await bookingLinksOf(email)) ?? { state: "server" as const, links: [] }),
  answers(m.bookingGuest, async ({ ref }) => ({ guest: await guestOfBookingRef(db, ref) })),
  answers(m.bookingFile, async (booking) => ({ filed: await db.transaction((tx) => fileBooking(tx, booking)) })),
  answers(m.calendarChanged, ({ email }) => calendarChangedInArctic(db, email)),
  answers(m.roomLookup, (lookup) => (lookup.orgId === libraryOrgId() ? answerLookup(db, lookup) : refuse("unknown_org", 403))),
  answers(m.callTell, (event) => callFromCape(event)),
  answers(m.roomTell, (event) => roomFromLibrary(event)),
  ...growthAnswers,
  ...sechuraAnswers,
];
