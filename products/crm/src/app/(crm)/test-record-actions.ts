"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { TEST_RECORD_KINDS, setTestRecord, type TestRecordKind } from "@/modules/test-records/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";

const PAGES: Record<TestRecordKind, string> = { company: "/companies", lead: "/leads", deal: "/deals", partner_lead: "/partner-leads" };

/**
 * The "Test record" toggle on the company, lead and opportunity pages. Admins
 * only (Bastian's PRD gives flagging a test record to admins alone), and the
 * MCP tool `set_test_record` is its twin. Bound with the record and the value
 * it sets, so the form posts nothing of its own.
 */
export async function setTestRecordAction(
  kind: TestRecordKind,
  id: string,
  isTest: boolean,
  _prev: ActionState,
  _form: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  if (!TEST_RECORD_KINDS.includes(kind)) return { error: "That is not a record a test flag goes on." };
  try {
    await db.transaction((tx) => setTestRecord(tx, { kind, id, isTest: isTest === true }, admin.id));
  } catch (err) {
    return actionError(err, "Could not change the test flag.");
  }
  revalidatePath(`${PAGES[kind]}/${id}`);
  revalidatePath(PAGES[kind]);
  // A partnership lead or a company decides whether its partner is a test one.
  if (kind === "partner_lead" || kind === "company") revalidatePath("/partners", "layout");
  return {};
}
