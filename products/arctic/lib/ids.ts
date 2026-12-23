import "server-only";
import { createIdFactory, URL_ALPHABET } from "@codefox/shared/ids/index.ts";

const HEX = "0123456789abcdef";

/**
 * Each shape keeps the alphabet and length of the ids already stored: `lib/assistant.ts` matches a meeting id
 * as `m_` and 12 hex characters.
 */

/** Meetings (`m`), transcript segments, chat lines and simulated bots. */
export const newId = createIdFactory({ kind: "random", alphabet: HEX, length: 12 });

export const newPersonId = createIdFactory<"usr" | "inv">({ kind: "random", alphabet: HEX, length: 16 });

/** A tab meeting's made-up bot id, never a real bot's. */
const tabId = createIdFactory<"tab">({ kind: "random", alphabet: HEX, length: 32 });
export const newTabBotId = (): string => tabId("tab");

export const newBookingId = createIdFactory<"bt" | "bk">({ kind: "random", alphabet: URL_ALPHABET, length: 16 });
