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

/**
 * The record panel's reads for a Microsoft 365 account, the twin of
 * `google/service.ts`: the same shapes, so the panel draws either. Under
 * MICROSOFT_PROVIDER=mock they are the Google mock's sample data, which is
 * built around the CRM's own contacts and knows no provider.
 */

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

/** Mailbox warmth for the panel's people (15-minute cache), read as Google's is. */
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

/**
 * Directory photos for contacts with none, Google's import on Graph. Graph hands
 * over the image rather than a link, so it is stored as the portrait the other
 * sources store. Real provider only: the mock has no directory.
 */
export async function importContactPhotos(tx: DbOrTx, userId: string): Promise<number> {
  if (providerName() !== "microsoft") return 0;
  const { accessToken } = await getAccessToken(tx, userId);
  return fillContactPhotos(tx, async (email) => {
    const bytes = await graphPhotoByEmail(accessToken, email);
    return bytes ? portraitData(bytes) : null;
  });
}

/**
 * The nightly rollup's Outlook half: each connected person's own mailbox, on the
 * consent they already gave. Google's half reads through a service account; the
 * equal here is an application permission a tenant administrator grants, and it
 * is off unless the box asks (`microsoftApplicationMail`). Then the mailboxes
 * ENGAGEMENT_MAILBOXES names are read as the app too, never the directory, and a
 * mailbox already read on its owner's consent is not read twice. Off, a mailbox
 * nobody connected is not counted.
 * `only` is ENGAGEMENT_MAILBOXES when it is set. `failed` says one could not be
 * read, which keeps the rollup from dropping the companies only it would refresh;
 * a box that asked for the application read and cannot have it says the same.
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
