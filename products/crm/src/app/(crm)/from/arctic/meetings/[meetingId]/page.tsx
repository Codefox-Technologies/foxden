import { notFound, redirect } from "next/navigation";
import { isFindableId } from "@codefox/shared/contracts/fennec-find.ts";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { findRecordFromArcticMeeting } from "@/modules/source-records/service";
import { sourceRecordsRepo } from "@/modules/source-records/repository";
import { NotFiledYet } from "../../../not-filed-yet";

export const dynamic = "force-dynamic";

/**
 * Where an Arctic meeting's "Open in Fennec" link lands. It finds the record the meeting was
 * filed on and redirects there; the record page decides what this person may see, so nothing of the record is
 * drawn here. Signed out, `requireUser` sends the visitor through sign-in and back to this path.
 */
export default async function FromArcticMeeting({ params }: { params: Promise<{ meetingId: string }> }) {
  const { meetingId } = await params;
  // A path Arctic's id could not have made is not a lookup, and never reaches the database.
  if (!isFindableId(meetingId)) notFound();
  await requireUser();
  const found = await findRecordFromArcticMeeting(sourceRecordsRepo(db), meetingId);
  if (found) redirect(found.path);
  return <NotFiledYet what="meeting" path={`/from/arctic/meetings/${meetingId}`} />;
}
