/**
 * What Fennec sends to `/api/suite/fennec`, once the route has verified its signature over the raw body:
 * parsed with the shared contract (`fennecToLibrarySchema`, never a schema of Library's own), checked
 * against an organisation this install has, and handed to the company events (./client-spaces.ts) or
 * the document move (./documents.ts). Every refusal is a code from `LIBRARY_FENNEC_ERRORS`.
 */
import { fennecToLibrarySchema, type LibraryCompanyAnswer, type LibraryFennecError, type LibraryMoveAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import { NoManagerError, receiveCompanyEvent } from "./client-spaces";
import { receiveDocumentMove, type MoveDeps } from "./documents";

export type Received = { ok: true; answer: LibraryCompanyAnswer | LibraryMoveAnswer } | { ok: false; status: 400 | 403 | 502 | 503; error: LibraryFennecError };

export async function receiveFennec(db: Db, body: unknown, d: MoveDeps = {}): Promise<Received> {
  const parsed = fennecToLibrarySchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: "invalid_body" };
  const message = parsed.data;
  const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, message.orgId));
  if (!org) return { ok: false, status: 403, error: "unknown_org" };
  try {
    if (message.type === "fennec.document.move") return await receiveDocumentMove(db, message, d);
    return { ok: true, answer: await receiveCompanyEvent(db, message) };
  } catch (err) {
    // Nobody to manage the space it needs: an admin's setting, or the first admin, puts that right, and Fennec tries again.
    if (err instanceof NoManagerError) return { ok: false, status: 503, error: "no_manager" };
    throw err;
  }
}
