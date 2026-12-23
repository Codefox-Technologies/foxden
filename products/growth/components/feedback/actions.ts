"use server";

import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { listReviewSites } from "@/lib/feedback/reviews";

export async function askChoicesAction(): Promise<{ sites: Array<{ id: string; name: string }> }> {
  await requireActionUser();
  return { sites: (await listReviewSites(getDb())).map((s) => ({ id: s.id, name: s.name })) };
}
