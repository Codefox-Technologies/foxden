import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * Sending half of `bug.reported`, called by each product's relay route (the intake is HMAC-signed, so no browser posts to it).
 * Screenshots upload first and the event carries their ids, keeping it small enough to sign, log and replay.
 * Base64 in JSON, not multipart: every receiver already verifies an HMAC over a raw JSON body.
 */

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod/v4";
import {
  BUG_IMAGE_MAX_BYTES,
  BUG_KINDS,
  BUG_MAX_ATTACHMENTS,
  BUG_SEVERITIES,
  bugImageTypeSchema,
  buildBugReported,
  type AppId,
  type BugAttachment,
  type BugReportedInput,
} from "./events.ts";
import { IDEMPOTENCY_HEADER, SIGNATURE_HEADER, idempotencyKey, signBody } from "./hmac.ts";

/** Where a signed report lands on the receiver. */
export const BUG_INTAKE_PATH = "/api/webhooks/bug-report";
/** Where its screenshots land, one call each. */
export const BUG_ATTACHMENT_PATH = "/api/webhooks/bug-report/attachments";

export function bugIntakeUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${BUG_INTAKE_PATH}`;
}

export function bugAttachmentUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${BUG_ATTACHMENT_PATH}`;
}

/** Both halves required, no default: unset means unwired, and the button is hidden. */
export interface BugReportDestination {
  origin: string;
  secret: string;
}

export function bugReportDestination(
  origin: string | null | undefined,
  secret: string | null | undefined,
): BugReportDestination | null {
  const o = (origin ?? "").trim().replace(/\/+$/, "");
  const s = (secret ?? "").trim();
  if (!o || !s) return null;
  if (!/^https?:\/\//i.test(o)) return null;
  return { origin: o, secret: s };
}

/** The body of one attachment upload. The receiver verifies an HMAC over it. */
export const bugAttachmentUploadSchema = z.object({
  filename: z.string().min(1).max(300),
  contentType: bugImageTypeSchema,
  /** Standard base64, no data: prefix. The receiver re-hashes what it decodes. */
  contentBase64: z.string().min(1).max(Math.ceil((BUG_IMAGE_MAX_BYTES * 4) / 3) + 1024),
  /** Lowercase hex over the DECODED bytes. */
  sha256: z.string().regex(/^[a-f0-9]{64}$/, "sha256_hex_expected"),
});

export type BugAttachmentUpload = z.infer<typeof bugAttachmentUploadSchema>;

const bugAttachmentUploadResultSchema = z.object({
  objectId: z.string().min(1).max(200),
});

/** One screenshot as the relay route received it from its own browser. */
export interface BugScreenshot {
  filename: string;
  contentType: string;
  content: Uint8Array;
}

export function sha256Hex(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Leading bytes of each allowed format. The receiver sniffs too; this is not the security boundary. */
const MAGIC: readonly [Uint8Array, string][] = [
  [new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png"],
  [new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg"],
  [new Uint8Array([0x47, 0x49, 0x46, 0x38]), "image/gif"],
  [new Uint8Array([0x52, 0x49, 0x46, 0x46]), "image/webp"],
];

export function looksLikeAllowedImage(content: Uint8Array): boolean {
  for (const [magic, mime] of MAGIC) {
    if (magic.every((byte, i) => content[i] === byte)) {
      if (mime === "image/webp") {
        // "WEBP" at offset 8, or it is some other RIFF payload.
        return content[8] === 0x57 && content[9] === 0x45 && content[10] === 0x42 && content[11] === 0x50;
      }
      return true;
    }
  }
  return false;
}

export class BugAttachmentRejected extends Error {}

/** Throws `BugAttachmentRejected` for sender-visible faults (a 400), a plain `Error` for transport/upstream (a 502). */
export async function uploadBugAttachment(
  destination: BugReportDestination,
  screenshot: BugScreenshot,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<BugAttachment> {
  const { timeoutMs = 15_000, fetchImpl = fetch } = options;

  const contentType = bugImageTypeSchema.safeParse(screenshot.contentType);
  if (!contentType.success) {
    throw new BugAttachmentRejected(`unsupported image type: ${screenshot.contentType}`);
  }
  if (screenshot.content.byteLength === 0) {
    throw new BugAttachmentRejected("empty file");
  }
  if (screenshot.content.byteLength > BUG_IMAGE_MAX_BYTES) {
    throw new BugAttachmentRejected(`file too large: ${screenshot.content.byteLength} bytes`);
  }
  if (!looksLikeAllowedImage(screenshot.content)) {
    throw new BugAttachmentRejected("file content is not a PNG, JPEG, GIF or WEBP");
  }

  const sha256 = sha256Hex(screenshot.content);
  const body = JSON.stringify({
    filename: screenshot.filename.slice(0, 300),
    contentType: contentType.data,
    contentBase64: Buffer.from(screenshot.content).toString("base64"),
    sha256,
  } satisfies BugAttachmentUpload);

  const res = await fetchImpl(bugAttachmentUrl(destination.origin), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [SIGNATURE_HEADER]: signBody(body, destination.secret),
    },
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`attachment upload failed: http_${res.status}`);

  const parsed = bugAttachmentUploadResultSchema.safeParse(await res.json());
  if (!parsed.success) throw new Error("attachment upload failed: unexpected response");

  return {
    objectId: parsed.data.objectId,
    filename: screenshot.filename.slice(0, 300),
    contentType: contentType.data,
    bytes: screenshot.content.byteLength,
    sha256,
  };
}

/** What the dialog posts. Trusted only for what the person chose; `reporter`, `orgId` and `source` come from the session. */
export const bugReportSubmissionSchema = z.object({
  kind: z.enum(BUG_KINDS),
  severity: z.enum(BUG_SEVERITIES),
  description: z.string().min(10).max(5000),
  context: z.object({
    pageUrl: z.string().max(2000).nullable().optional(),
    route: z.string().max(300).nullable().optional(),
    userAgent: z.string().max(500).nullable().optional(),
    viewport: z.string().max(40).nullable().optional(),
    release: z.string().max(120).nullable().optional(),
    requests: boundedArray(z.object({
          method: z.string().max(10),
          path: z.string().max(2000),
          status: z.number().int().min(0).max(599),
          durationMs: z.number().int().min(0).max(600_000).nullable().optional(),
        }), 40)
      .optional(),
    errors: boundedArray(z.object({
          kind: z.enum(["error", "unhandledrejection"]),
          message: z.string().max(300),
        }), 40)
      .optional(),
    capturedAt: z.string().datetime(),
  }),
  screenshots: boundedArray(z.object({
        filename: z.string().min(1).max(300),
        contentType: z.string().min(1).max(160),
        contentBase64: z.string().min(1).max(Math.ceil((BUG_IMAGE_MAX_BYTES * 4) / 3) + 1024),
      }), BUG_MAX_ATTACHMENTS)
    .optional(),
});

export type BugReportSubmission = z.infer<typeof bugReportSubmissionSchema>;

export const bugReportReceiptSchema = z.object({
  /** The ticket's own name, e.g. `FOX-214`. */
  ref: z.string().min(1).max(60),
  duplicate: z.boolean().optional(),
});

export interface RelayBugReportOptions {
  body: unknown;
  destination: BugReportDestination;
  /** The product doing the relaying. Never read from the body. */
  source: AppId;
  /** The reporter's tenant, from the session. Never read from the body. */
  orgId: string;
  /** The signed-in person, from the session. Never read from the body. */
  reporter: { email: string; name?: string | null };
  /** Overrides the generated report id. Only a test should pass this. */
  reportId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** A relay route minus its framework; the route only authorizes the session and names the reporter. */
export async function relayBugReport(
  options: RelayBugReportOptions,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const parsed = bugReportSubmissionSchema.safeParse(options.body);
  if (!parsed.success) {
    // Never the zod detail: it quotes what the person typed.
    return { status: 400, body: { error: "invalid_report" } };
  }

  const screenshots: BugScreenshot[] = [];
  for (const shot of parsed.data.screenshots ?? []) {
    const content = Buffer.from(shot.contentBase64, "base64");
    // Decodes to nothing: a client bug, and the report still stands.
    if (content.byteLength === 0) continue;
    screenshots.push({ filename: shot.filename, contentType: shot.contentType, content });
  }

  const context = parsed.data.context;
  const result = await submitBugReport({
    destination: options.destination,
    screenshots,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    report: {
      orgId: options.orgId,
      source: options.source,
      reportId: options.reportId ?? newReportId(),
      kind: parsed.data.kind,
      severity: parsed.data.severity,
      description: parsed.data.description,
      reporter: options.reporter,
      emittedAt: new Date().toISOString(),
      context: {
        pageUrl: context.pageUrl ?? null,
        route: context.route ?? null,
        userAgent: context.userAgent ?? null,
        viewport: context.viewport ?? null,
        release: context.release ?? null,
        requests: (context.requests ?? []).map((r) => ({ ...r, durationMs: r.durationMs ?? null })),
        errors: context.errors ?? [],
        capturedAt: context.capturedAt,
      },
    },
  });

  if (result.status === "failed") {
    // 502: the failure is upstream.
    return { status: 502, body: { error: "delivery_failed" } };
  }
  return {
    status: 200,
    body: { ref: result.ref ?? null, duplicate: result.duplicate ?? false },
  };
}

/** What a relay route adds to `bugReportResponse`: the things only it knows. */
export interface BugReportRouteOptions {
  /** The intake pair this product resolved from its own env. Null means unwired, and the answer is a 503. */
  destination: BugReportDestination | null;
  /** The product doing the relaying. Never read from the body. */
  source: AppId;
  /** The reporter's tenant, from the session. Never read from the body. */
  orgId: string;
  /** The signed-in person, from the session. Never read from the body. */
  reporter: { email: string; name?: string | null };
  /**
   * Which 503 body an unwired instance answers with: `"json"` is
   * `{ error: "not_configured" }` (Fennec, Arctic, Admin), `"text"` is the plain
   * string the other five shipped. The two shapes predate this helper; both are
   * kept byte for byte, and each route pins the one it has always answered with.
   */
  notConfigured: "json" | "text";
  /** Tests only, forwarded to `relayBugReport`. */
  reportId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * The body of every product's `/api/bug-report` route: the 503 when this install
 * is not wired, the JSON parse (400 `invalid_json`), the relay, and the status
 * mapping. The route keeps only what it alone knows: its session lookup and 401,
 * the orgId, the reporter and its `source`. Framework-free (a Request in, a
 * Response out), so any product's bundler takes it.
 */
export async function bugReportResponse(
  request: Request,
  options: BugReportRouteOptions,
): Promise<Response> {
  const { destination, notConfigured } = options;
  // The rail hides the button while the destination is null, so reaching the
  // route is a stale tab or a direct call: 503 rather than a silent success.
  if (!destination) {
    return notConfigured === "json"
      ? Response.json({ error: "not_configured" }, { status: 503 })
      : new Response("Bug reporting is not configured", { status: 503 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }

  const result = await relayBugReport({
    body,
    destination,
    source: options.source,
    orgId: options.orgId,
    reporter: options.reporter,
    reportId: options.reportId,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
  });
  return Response.json(result.body, { status: result.status });
}

/** Per-submission id; also the receiver's idempotency key, so retries collapse and distinct reports don't. */
export function newReportId(): string {
  return `bug_${randomUUID()}`;
}

export interface SubmitBugReportOptions {
  destination: BugReportDestination;
  /** Everything but the attachments, which this function uploads and fills in. */
  report: Omit<BugReportedInput, "attachments">;
  screenshots?: BugScreenshot[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type SubmitBugReportResult =
  | { status: "delivered"; reportId: string; attachments: number; ref: string | null; duplicate: boolean }
  | { status: "failed"; reason: string };

/**
 * Upload the screenshots, then deliver. A failed upload drops that screenshot, never the report.
 * Posts directly rather than via `deliverEvent` because the receipt's ref is shown to the reporter.
 */
export async function submitBugReport(
  options: SubmitBugReportOptions,
): Promise<SubmitBugReportResult> {
  const { destination, report, screenshots = [], timeoutMs = 15_000, fetchImpl = fetch } = options;

  const uploads = await Promise.allSettled(
    screenshots
      .slice(0, BUG_MAX_ATTACHMENTS)
      .map((screenshot) => uploadBugAttachment(destination, screenshot, { timeoutMs, fetchImpl })),
  );
  const attachments: BugAttachment[] = [];
  for (const upload of uploads) {
    if (upload.status === "fulfilled") {
      attachments.push(upload.value);
      continue;
    }
    // Never the filename or the bytes — this line goes to a product log.
    const reason = upload.reason instanceof Error ? upload.reason.message : "unknown";
    console.error(`[bug-report] screenshot dropped from ${report.reportId}: ${reason}`);
  }

  let event;
  try {
    event = buildBugReported({ ...report, attachments });
  } catch (err) {
    // A build failure is this mapping being wrong, not the receiver being down.
    return { status: "failed", reason: err instanceof Error ? err.name : "invalid_report" };
  }

  const body = JSON.stringify(event);
  try {
    const res = await fetchImpl(bugIntakeUrl(destination.origin), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [SIGNATURE_HEADER]: signBody(body, destination.secret),
        [IDEMPOTENCY_HEADER]: idempotencyKey(event),
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.error(`[bug-report] delivery failed for ${event.id}: http_${res.status}`);
      return { status: "failed", reason: `http_${res.status}` };
    }
    const receipt = bugReportReceiptSchema.safeParse(await res.json().catch(() => null));
    return {
      status: "delivered",
      reportId: report.reportId,
      attachments: attachments.length,
      // A receiver that answers 2xx with no ref has still filed the report.
      ref: receipt.success ? receipt.data.ref : null,
      duplicate: receipt.success ? (receipt.data.duplicate ?? false) : false,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.name : "transport_error";
    console.error(`[bug-report] delivery failed for ${event.id}: ${reason}`);
    return { status: "failed", reason };
  }
}
