/**
 * Runs once the route has verified the signature over the raw body. Parsed with the shared contract, never
 * a schema of Library's own, and checked against an organisation this install has. Every refusal is a code
 * from `LIBRARY_FENNEC_ERRORS`.
 */
import { fennecToLibrarySchema, type LibraryAccountPeopleAnswer, type LibraryCompanyAnswer, type LibraryClientShelfAnswer, type LibraryFennecError, type LibraryMoveAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import { receiveAccountPeople } from "./accounts";
import { NoManagerError, receiveCompanyEvent } from "./client-spaces";
import { receiveDocumentMove, type MoveDeps } from "./documents";
import { answerClientShelf } from "./shelf";

export type Received = { ok: true; answer: LibraryCompanyAnswer | LibraryMoveAnswer | LibraryAccountPeopleAnswer | LibraryClientShelfAnswer } | { ok: false; status: 400 | 403 | 502 | 503; error: LibraryFennecError };

export async function receiveFennec(db: Db, body: unknown, d: MoveDeps = {}): Promise<Received> {
  const parsed = fennecToLibrarySchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: "invalid_body" };
  const message = parsed.data;
  const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, message.orgId));
  if (!org) return { ok: false, status: 403, error: "unknown_org" };
  try {
    if (message.type === "fennec.document.move") return await receiveDocumentMove(db, message, d);
    if (message.type === "fennec.account.people") return { ok: true, answer: await receiveAccountPeople(db, message) };
    if (message.type === "fennec.client.shelf") return { ok: true, answer: await answerClientShelf(db, message) };
    return { ok: true, answer: await receiveCompanyEvent(db, message) };
  } catch (err) {
    // Nobody to manage the space it needs: an admin's setting, or the first admin, puts that right, and Fennec tries again.
    if (err instanceof NoManagerError) return { ok: false, status: 503, error: "no_manager" };
    throw err;
  }
}
