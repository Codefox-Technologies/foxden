/**
 * Any product → Library: "file this document". Library is the suite's
 * one document home: whatever a person uploads or a product generates is filed there as a page with versions,
 * with a link back to the record it came from. The product keeps its own record; Library keeps the filed copy.
 *
 * - **One door on Library's origin,** {@link LIBRARY_DOCUMENTS_PATH}, for every product. The product names itself
 *   in {@link SOURCE_HEADER} so Library can pick the pair's secret, the signature proves it, and the parsed body's
 *   `source` must say the same. Each product signs with **its own pair's secret** (`LIBRARY_CORSAC_SECRET`,
 *   `LIBRARY_FENNEC_SECRET`, …), never a suite-wide one: one product's credential cannot file as another.
 * - **Signed as every Library pair is:** a POST signed over `${timestamp}.${body}`, inside the suite's 300 s window,
 *   verified over the raw body before anything is parsed.
 * - **Idempotent on (source, document, version).** `id` is {@link filingId} of the three, the same on every retry,
 *   and Library answers a version it already filed with the page it became. A retry after a lost answer files
 *   nothing twice.
 * - **The bytes never ride in the body.** `file` is a {@link fileRefSchema} on the source's origin; Library fetches
 *   it with `fetchFile` (pinned to the source's origin, signed with the same pair secret, checked by hash), and the
 *   source serves it with `serveSuiteFile` (`../files/serve.ts`).
 * - **Never wider than the source.** `visibility` is the rung the document is readable at in the source.
 *   `private` never leaves a product, so the schema has no such value. A filing lands in
 *   the product's own space, readable by admins; only an `org` document with a `client` lands in that client's
 *   space, which every member reads, as the client's record does in Fennec.
 * - **Opt-in, never by default.** A product files only while its pair's secret is set and an admin chose to file
 *   that kind (each product's own setting, on screen and over MCP). An apex never turns it on.
 * - **Never in the way.** {@link fileToLibrary} never throws. The product calls it from its own durable outbox,
 *   enqueued in the transaction that wrote the document, so a Library outage delays a filing and fails nothing.
 */

import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId, fileRefSchema } from "./events.ts";
import { signFennecToLibrary, verifyFennecToLibrary, type VerifyFennecToLibraryResult } from "./library-fennec.ts";

export const LIBRARY_FILING_VERSION = 1 as const;

/** On Library's origin: every product's filings. */
export const LIBRARY_DOCUMENTS_PATH = "/api/suite/documents";

/** Which product is filing. Unsigned, it only picks the secret the signature is checked with. */
export const SOURCE_HEADER = "x-codefox-source";

/**
 * What each product files, as kind → the folder it lands in. Adding a product is a row here, its pair's peer in
 * Library (`filingPeer`), and its producer.
 */
export const LIBRARY_FILING_KINDS = {
  corsac: { signed: "Signed documents" },
  fennec: { document: "Documents" },
} as const;

export type FilingSource = keyof typeof LIBRARY_FILING_KINDS;
export const FILING_SOURCES = Object.keys(LIBRARY_FILING_KINDS) as FilingSource[];
export type FilingKind<S extends FilingSource = FilingSource> = keyof (typeof LIBRARY_FILING_KINDS)[S] & string;

/** Every kind a product files, for its settings and its MCP tool. */
export function filingKinds<S extends FilingSource>(source: S): FilingKind<S>[] {
  return Object.keys(LIBRARY_FILING_KINDS[source]) as FilingKind<S>[];
}

/** The folder a kind lands in. */
export function filingFolder(source: FilingSource, kind: string): string | null {
  return (LIBRARY_FILING_KINDS[source] as Record<string, string>)[kind] ?? null;
}

/** The one id a filing has, the same on every retry: Library keeps it once. */
export function filingId(source: FilingSource, documentId: string, version: number): string {
  return `${source}_${documentId}_v${version}`;
}

/** Library's place for a product's documents: the readable rungs a filing may carry. */
export const FILING_VISIBILITY = ["org", "admins"] as const;

const person = z.object({
  /** Credited to the Library member with this address, else shown under the name, marked as filed from the source. */
  email: z.string().email().max(320).nullable(),
  name: z.string().max(200).nullable(),
});

export const libraryFilingSchema = z
  .object({
    v: z.literal(LIBRARY_FILING_VERSION),
    type: z.literal("suite.document.filed"),
    source: z.enum(FILING_SOURCES as [FilingSource, ...FilingSource[]]),
    /** `org_<domain>`: the Library organisation, as every Library pair names it. */
    orgId: codeShapedId(120),
    /** {@link filingId}. */
    id: codeShapedId(200),
    emittedAt: z.string().datetime(),
    document: z.object({
      /** The record's id in the source: one Library page per (source, id). */
      id: codeShapedId(120),
      /** 1 for the first file of it; each new file is the next version of the same page. */
      version: z.number().int().min(1).max(100_000),
      title: z.string().trim().min(1).max(200),
      /** One of the source's {@link LIBRARY_FILING_KINDS}. */
      kind: z.string().min(1).max(80),
      /** The record in the source, linked from the page. */
      url: z.string().url().max(2000),
      createdAt: z.string().datetime(),
      note: z.string().max(2000).nullable(),
    }),
    visibility: z.enum(FILING_VISIBILITY),
    /** The client it belongs to, where the source has one (a Fennec company): its client space, if `org`. */
    client: z.object({ id: codeShapedId(120), name: z.string().trim().min(1).max(300) }).nullable(),
    file: fileRefSchema,
    createdBy: person.nullable(),
    /** Who else the source credits on it (a document's signers), shown on the page's version note. */
    people: boundedArray(person, 50).default([]),
  })
  .superRefine((f, ctx) => {
    if (!filingFolder(f.source, f.document.kind)) ctx.addIssue({ code: "custom", path: ["document", "kind"], message: "unknown_kind" });
    if (f.file.app !== f.source) ctx.addIssue({ code: "custom", path: ["file", "app"], message: "file_not_the_sources" });
    if (f.file.orgId !== f.orgId) ctx.addIssue({ code: "custom", path: ["file", "orgId"], message: "file_not_this_org" });
    if (f.id !== filingId(f.source, f.document.id, f.document.version)) ctx.addIssue({ code: "custom", path: ["id"], message: "id_not_the_filings" });
  });

export type LibraryFiling = z.infer<typeof libraryFilingSchema>;

/**
 * Why Library will not file a version. Final for that version: the source records it and does not send it again,
 * since the same file gets the same answer. Anything that might pass later (either side unreachable, nobody to
 * manage a new space yet) is a non-2xx answer instead, and the source's outbox tries again.
 *
 * `space_unavailable` (as Library's answer to a Fennec move, `library-fennec.ts`): the space the version belongs in is
 * archived or deleted, so nothing is filed into it. Final for this version too, so no outbox retries it for as long as
 * the space stays closed; once the space is restored, the document's next version files as usual. A source built
 * before this code reads the answer as unreadable and tries again, as it did when Library answered 500.
 */
export const LIBRARY_FILING_REFUSALS = ["hash_mismatch", "too_large", "not_found", "not_exportable", "empty", "space_unavailable"] as const;
export type LibraryFilingRefusal = (typeof LIBRARY_FILING_REFUSALS)[number];

export const libraryFilingAnswerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("filed"), pageId: z.string().min(1).max(120), url: z.string().url().max(2000), version: z.number().int().min(1) }),
  z.object({ status: z.literal("refused"), code: z.enum(LIBRARY_FILING_REFUSALS), message: z.string().max(500) }),
]);

export type LibraryFilingAnswer = z.infer<typeof libraryFilingAnswerSchema>;

/** Library's refusals of the request itself, as `{ error: <code> }`: a code, never prose. */
export const LIBRARY_FILING_ERRORS = [
  "not_configured",
  "bad_timestamp",
  "stale_request",
  "bad_signature",
  "invalid_body",
  "unknown_org",
  "no_manager",
  "fetch_failed",
] as const;
export type LibraryFilingError = (typeof LIBRARY_FILING_ERRORS)[number];

type Unstamped = Omit<z.input<typeof libraryFilingSchema>, "v" | "type" | "id" | "emittedAt"> & { emittedAt?: Date };

/** A filing, stamped: the caller's facts, with the version, the type and the id written here. Throws on a bad one. */
export function buildLibraryFiling(input: Unstamped): LibraryFiling {
  const { emittedAt, ...rest } = input;
  return libraryFilingSchema.parse({
    ...rest,
    v: LIBRARY_FILING_VERSION,
    type: "suite.document.filed",
    id: filingId(input.source, input.document.id, input.document.version),
    emittedAt: (emittedAt ?? new Date()).toISOString(),
  });
}

/** The headers for one POST of exactly `body`, from `source`, to {@link LIBRARY_DOCUMENTS_PATH}. */
export function signLibraryFiling(body: string, source: FilingSource, secret: string, now: () => Date = () => new Date()): Record<string, string> {
  return { ...signFennecToLibrary(body, secret, now), [SOURCE_HEADER]: source };
}

/** Over the RAW body, before it is parsed. Never throws. */
export function verifyLibraryFiling(input: { rawBody: string; headers: { get(name: string): string | null }; secret: string; now?: () => Date }): VerifyFennecToLibraryResult {
  return verifyFennecToLibrary(input);
}

/** The source named in the request, if it is one that files; still to be proved by the signature. */
export function claimedFilingSource(headers: { get(name: string): string | null }): FilingSource | null {
  const claimed = headers.get(SOURCE_HEADER);
  return claimed && (FILING_SOURCES as string[]).includes(claimed) ? (claimed as FilingSource) : null;
}

export type FilingResult =
  /** Library has it: record the page on the source's row. */
  | { status: "filed"; pageId: string; url: string; version: number }
  /** Final: record why, and do not send this version again. */
  | { status: "refused"; code: LibraryFilingRefusal; message: string }
  /** Not now: hand the job back to the outbox. `reason` is a code, never a body. */
  | { status: "retry"; reason: string };

/**
 * Sends one filing. Never throws: a Library outage, a timeout or an answer it cannot read is `retry`, so the
 * caller's outbox decides when to try again and the product's own action never waits on Library.
 */
export async function fileToLibrary(input: {
  filing: LibraryFiling;
  /** Library's origin, as the product resolved it (`pairedPeer`). */
  origin: string;
  secret: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
}): Promise<FilingResult> {
  const { filing, origin, secret, fetchImpl = fetch, timeoutMs = 60_000, now } = input;
  const body = JSON.stringify(filing);
  let res: Response;
  try {
    res = await fetchImpl(new URL(LIBRARY_DOCUMENTS_PATH, origin), {
      method: "POST",
      headers: signLibraryFiling(body, filing.source, secret, now),
      body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { status: "retry", reason: err instanceof Error ? err.name : "transport_error" };
  }
  if (!res.ok) {
    const error = await res.json().then((b: { error?: unknown }) => b?.error, () => null);
    return { status: "retry", reason: typeof error === "string" && (LIBRARY_FILING_ERRORS as readonly string[]).includes(error) ? error : `http_${res.status}` };
  }
  const answer = libraryFilingAnswerSchema.safeParse(await res.json().catch(() => null));
  if (!answer.success) return { status: "retry", reason: "unreadable_answer" };
  return answer.data;
}
