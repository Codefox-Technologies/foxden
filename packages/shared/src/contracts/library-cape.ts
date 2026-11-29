/**
 * Library → Cape (Library's brain, H14 "Phone calls filed"): Library reading one call
 * Cape told the suite had ended (`cape.call.ended`, ./suite-events.ts), to file its notes in the client's space as an
 * Arctic call's are. One contract with two owners, imported at both ends, in the shape of Library → Arctic
 * (`./library-arctic.ts`).
 *
 * - **One door on Cape's origin,** {@link CAPE_LIBRARY_PATH}, signed as every Library pair is (Library's lookups to
 *   Fennec, its door to Corsac: `signFennecToLibrary` / `verifyFennecToLibrary`, over `${timestamp}.${body}` inside the
 *   suite's 300 s window) with this pair's one secret (`LIBRARY_CAPE_SECRET`, the same on both boxes; `foxden` writes it
 *   as the `library->cape` link). A read that answers personal data, so a replay matters: the window bounds it, and a
 *   replayed read only answers again what the pair may already read.
 * - **What a page is made of, and nothing else:** the call's facts, its path on Cape (never an address), the Fennec
 *   contact Cape holds the other party as
 *   (the one a click-to-call named, or the number's one match: never a guess between two, and never the number
 *   itself), the outcome's label, the agent's wrap-up note, and Cape's summary and follow-up. **Never the transcript,
 *   the recording or the caller's number:** those stay in Cape, under its own rules, and the page links back to the
 *   call there.
 * - **`settled`** is Cape's word that nothing more is coming for the call: the owner's wrap-up saved (or not coming:
 *   nobody took the call, or an hour has passed), and every recording imported and its AI work finished or not
 *   coming. Library files a call once it is settled, and asks again later while it is not.
 * - **Not found alike** for no such call, a call that is not a customer's (an internal one, an outbound call never
 *   placed), and a call Cape does not hold for the organisation the read names, so a read never says which.
 */

import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";
import { signFennecToLibrary, verifyFennecToLibrary, type VerifyFennecToLibraryResult } from "./library-fennec.ts";

/** On Cape's origin: Library's read of a call. Beside `/api/suite/library`, which is an outsider-delivery door wherever it exists. */
export const CAPE_LIBRARY_PATH = "/api/suite/library/calls";

/** One call, by Cape's id, for the organisation the read names (`org_<domain>`, as every Library pair names it). */
export const libraryCallReadSchema = z
  .object({ type: z.literal("library.call.read"), orgId: codeShapedId(120), callId: codeShapedId(120) })
  .strict();
export type LibraryCallRead = z.infer<typeof libraryCallReadSchema>;

/** The most summary lines one answer carries (Cape's summaries hold five). */
export const CAPE_SUMMARY_MAX_LINES = 20;

export const capeCallSchema = z.object({
  id: codeShapedId(120),
  direction: z.enum(["inbound", "outbound"]),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  durationSec: z.number().int().min(0),
  /** The Fennec contact Cape holds the other party as, or null for none or several. */
  fennecContactId: codeShapedId(120).nullable(),
  /**
   * Where the call is on Cape, as a path only (`/calls/<id>`, the id URI-encoded), where its recording and transcript
   * stay. Never an address: the reader draws the link on the Cape address it reached, so Cape's own console address
   * (`CAPE_CONSOLE_ORIGIN`, which may differ) never decides whether a call can be read.
   */
  path: z
    .string()
    .max(400)
    .regex(/^\/calls\/(?!\.+$)(?:[A-Za-z0-9_.-]|%3A)+$/, "cape_call_path_expected"),
  /** The wrap-up's outcome as Cape labels it ("Interested"), or null. */
  outcome: z.string().max(120).nullable(),
  /** The agent's wrap-up note, or null. */
  note: z.string().max(4000).nullable(),
  /** Cape's summary of the call, a few short lines; empty when there is none (no recording, summaries off, retention). */
  summary: boundedArray(z.string().min(1).max(1000), CAPE_SUMMARY_MAX_LINES),
  followUp: z.string().max(1000).nullable(),
  settled: z.boolean(),
});
export type CapeCall = z.infer<typeof capeCallSchema>;

export const capeCallAnswerSchema = z.union([z.object({ found: z.literal(false) }), z.object({ found: z.literal(true), call: capeCallSchema })]);
export type CapeCallAnswer = z.infer<typeof capeCallAnswerSchema>;

/** The headers for one POST of exactly `body` to Cape's {@link CAPE_LIBRARY_PATH}: the suite's one Library pair signature. */
export function signLibraryToCape(body: string, secret: string, now: () => Date = () => new Date()): Record<string, string> {
  return signFennecToLibrary(body, secret, now);
}

/** Over the RAW body, before it is parsed. Never throws: a bad format and a bad key read the same. */
export function verifyLibraryToCape(input: { rawBody: string; headers: { get(name: string): string | null }; secret: string; now?: () => Date }): VerifyFennecToLibraryResult {
  return verifyFennecToLibrary(input);
}
