import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { isFindableId } from "@codefox/shared/contracts/fennec-find.ts";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { responses } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

export default async function FromFennecResponse({ params }: { params: Promise<{ responseId: string }> }) {
  const { responseId } = await params;
  if (!isFindableId(responseId)) notFound();
  await requirePageUser(`/from/fennec/responses/${responseId}`);
  const [found] = await db.select({ formId: responses.formId }).from(responses).where(eq(responses.id, responseId)).limit(1);
  if (!found) notFound();
  redirect(`/forms/${found.formId}/responses/${responseId}`);
}
