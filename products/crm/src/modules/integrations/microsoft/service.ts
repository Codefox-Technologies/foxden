import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { env, microsoftApplicationMail } from "@/config/env";
import { microsoftConnections, users } from "@/db/schema";
import { portraitData } from "@/modules/contact-photos/scrape";
import { mockSearchEvents, mockSearchMessages, mockSelfAddresses } from "@/modules/integrations/google/mock";
import { fillContactPhotos } from "@/modules/integrations/google/service";
import { computeSignals, withTtlCache } from "@/modules/integrations/google/signals";
import type {
  CalendarEvent,
  GmailMessage,
  GooglePerson,
  MessagePage,
  RelationshipSignals,
  SearchEventsOpts,
  SearchMessagesOpts,
} from "@/modules/integrations/google/types";
import { getSettings } from "@/modules/settings/registry";
import { getAccessToken } from "./connection";
import { graphListEvents, graphMailboxWindow, graphPhotoByEmail, graphRecentWindow, graphSearchMessages } from "./graph";
import { applicationToken } from "./oauth";

/** The same shapes as `google/service.ts`. The mock is Google's sample data. */

function providerName(): "mock" | "microsoft" | "off" {
  return env().MICROSOFT_PROVIDER;
}

export async function searchMessages(tx: DbOrTx, userId: string, opts: SearchMessagesOpts): Promise<MessagePage> {
  if (providerName() === "mock") return mockSearchMessages(opts);
  const { accessToken } = await getAccessToken(tx, userId);
  return graphSearchMessages(accessToken, opts);
}

export async function searchEvents(tx: DbOrTx, userId: string, opts: SearchEventsOpts): Promise<CalendarEvent[]> {
  if (providerName() === "mock") return mockSearchEvents(opts);
  const { accessToken } = await getAccessToken(tx, userId);
  return graphListEvents(accessToken, opts);
}

/** Cached for 15 minutes. */
export async function relationshipSignals(
  tx: DbOrTx,
  userId: string,
  subjectKey: string,
  people: GooglePerson[],
): Promise<RelationshipSignals> {
  const { engagementScore: weights, engagementBands } = await getSettings(tx);
  const banded = (signals: RelationshipSignals) => ({ ...signals, bands: engagementBands });
  return withTtlCache(`ms-signals:${userId}:${subjectKey}`, 15 * 60_000, async () => {
    if (providerName() === "mock") {
      const page = mockSearchMessages({ people, limit: 100 });
      return banded(computeSignals(page.items, mockSelfAddresses(), new Date(), weights));
    }
    const { accessToken, accountEmail } = await getAccessToken(tx, userId);
    const emails = people.map((p) => p.email).filter((e): e is string => Boolean(e));
    const messages = await graphRecentWindow(accessToken, { emails });
    const self = new Set<string>(accountEmail ? [accountEmail.toLowerCase()] : []);
    return banded(computeSignals(messages, self, new Date(), weights));
  });
}

/** Graph hands over the image rather than a link, so it is stored. Real provider only. */
export async function importContactPhotos(tx: DbOrTx, userId: string): Promise<number> {
  if (providerName() !== "microsoft") return 0;
  const { accessToken } = await getAccessToken(tx, userId);
  return fillContactPhotos(tx, async (email) => {
    const bytes = await graphPhotoByEmail(accessToken, email);
    return bytes ? portraitData(bytes) : null;
  });
}

/**
 * Each connected person's own mailbox, on the consent they gave. Only when the box asks
 * (`microsoftApplicationMail`) are the mailboxes ENGAGEMENT_MAILBOXES names also read as the app, never
 * the whole directory; one already read on its owner's consent is not read twice. `failed` says one could
 * not be read, or that the application read was asked for and refused: it keeps the rollup from dropping
 * the companies only that mailbox would refresh.
 */
export async function outlookMailboxWindows(
  tx: DbOrTx,
  only: ReadonlySet<string> | null,
): Promise<{ windows: Map<string, GmailMessage[]>; failed: boolean }> {
  const rows = await tx
    .select({ userId: microsoftConnections.userId, accountEmail: microsoftConnections.accountEmail })
    .from(microsoftConnections)
    .innerJoin(users, eq(users.id, microsoftConnections.userId))
    .where(and(isNull(users.disabledAt), eq(users.kind, "person")));
  const windows = new Map<string, GmailMessage[]>();
  let failed = false;
  for (const { userId, accountEmail } of rows) {
    const mailbox = accountEmail?.toLowerCase() ?? userId;
    if (only && !only.has(mailbox)) continue;
    try {
      const { accessToken } = await getAccessToken(tx, userId);
      windows.set(mailbox, await graphMailboxWindow(accessToken));
    } catch (err) {
      console.error(`[engagement] Outlook mailbox ${mailbox} failed:`, err);
      failed = true;
    }
  }
  const application = microsoftApplicationMail();
  if (application.state === "misconfigured") {
    console.error(`[engagement] ${application.problem}`);
    return { windows, failed: true };
  }
  if (application.state === "on") {
    for (const mailbox of application.mailboxes) {
      if (windows.has(mailbox)) continue;
      try {
        windows.set(mailbox, await graphMailboxWindow(await applicationToken(), mailbox));
      } catch (err) {
        console.error(`[engagement] Outlook mailbox ${mailbox} failed as the app:`, err);
        failed = true;
      }
    }
  }
  return { windows, failed };
}
