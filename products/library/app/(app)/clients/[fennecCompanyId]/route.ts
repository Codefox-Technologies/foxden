import { redirect } from "next/navigation";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readableClientSpace } from "@/lib/integrations/fennec/client-spaces";
import { companyType } from "@/lib/spaces/types";

/**
 * Fennec's company record links here, so the address is kept for good. Missing and unreadable lead to the
 * same list in the same words, so it neither confirms nor denies a space.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ fennecCompanyId: string }> }) {
  const user = await requirePageUser();
  const slug = await readableClientSpace(getDb(), viewerOf(user), (await params).fennecCompanyId);
  if (slug) redirect(`/s/${slug}`);
  const type = await companyType(getDb(), user.organisationId);
  redirect(hrefWith("/spaces", { type: type?.key, company: "none" }));
}
