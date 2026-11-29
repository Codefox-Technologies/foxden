import { notFound, redirect } from "next/navigation";
import { isFindableId } from "@codefox/shared/contracts/fennec-find.ts";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { findRecordFromPampasResponse } from "@/modules/source-records/service";
import { sourceRecordsRepo } from "@/modules/source-records/repository";
import { NotFiledYet } from "../../../not-filed-yet";

export const dynamic = "force-dynamic";

/**
 * Where a Pampas response's "Open in Fennec" link lands. It finds the lead the response became
 * and redirects there; the lead page decides what this person may see, so nothing of it is drawn here. Signed
 * out, `requireUser` sends the visitor through sign-in and back to this path.
 */
export default async function FromPampasResponse({ params }: { params: Promise<{ responseId: string }> }) {
  const { responseId } = await params;
  if (!isFindableId(responseId)) notFound();
  await requireUser();
  const found = await findRecordFromPampasResponse(sourceRecordsRepo(db), responseId);
  if (found) redirect(found.path);
  return <NotFiledYet what="response" path={`/from/pampas/responses/${responseId}`} />;
}
