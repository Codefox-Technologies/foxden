import { answers, refuse, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import { actionItemsRead, bookingLinks, calendarCopy, calendarWith, meetingsWanted } from "@codefox/shared/suite/app-messages.ts";
import { doorHolds, doorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import { bookingDefaultLink } from "@codefox/shared/suite/growth-messages.ts";
import { workFinished } from "@codefox/shared/suite/work-messages.ts";
import { defaultBookingLinkFor } from "@/lib/booking";
import { bookingLinksFor } from "@/lib/booking-fennec";
import { copyCalendar } from "@/lib/calendar-copy";
import { calendarsWith } from "@/lib/calendar-with";
import { heldForClient, openForClient } from "@/lib/client-door";
import { crmDestination, libraryDestination } from "@/lib/crm-notify";
import { getDb, getMeetingById } from "@/lib/db";
import { actionItemsOf } from "@/lib/fennec-action-items";
import { fennecPeoplePeer } from "@/lib/fennec-people";
import { takeLibraryWants } from "@/lib/library-pairing";
import { itemsOnBoard } from "@/lib/on-boards";
import { noteItemFinished, workSecret } from "@/lib/work";

/** What Arctic answers the other apps. */
export const peers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (app) => {
    if (app === "fennec") return crmDestination()?.secret;
    if (app === "library") return libraryDestination()?.secret;
    if (app === "growth") return process.env.GROWTH_ARCTIC_SECRET?.trim();
    if (app === "sechura") return workSecret();
    return null;
  },
  answers: [
    // The meeting push may go to another CRM: only a Fennec is told who can be booked.
    answers(bookingLinks, ({ email }) => (fennecPeoplePeer() ? bookingLinksFor(email) : refuse("not_configured", 404))),
    answers(calendarWith, (ask) => (fennecPeoplePeer() ? calendarsWith(ask) : refuse("not_configured", 404))),
    answers(calendarCopy, (ask) => (fennecPeoplePeer() ? copyCalendar(ask) : refuse("not_configured", 404))),
    answers(actionItemsRead, ({ meetingIds }) => actionItemsOf(meetingIds, getMeetingById, itemsOnBoard)),
    answers(meetingsWanted, (ask) => (getDb() ? takeLibraryWants(ask) : refuse("no_database", 503))),
    answers(doorHolds, heldForClient),
    answers(doorOpen, openForClient),
    answers(bookingDefaultLink, async ({ email }) => {
      const link = await defaultBookingLinkFor(email);
      return link ? { url: link.url, title: link.title.slice(0, 200) } : { url: null, title: null };
    }),
    answers(workFinished, noteItemFinished),
  ],
};
