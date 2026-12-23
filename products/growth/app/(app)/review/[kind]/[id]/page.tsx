import { notFound, redirect } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { askPageFor } from "../../where";

export const dynamic = "force-dynamic";

/** Reached by a reload or a pasted link; within the app the drawer opens instead (`app/(app)/@review`). */
export default async function ReviewPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  await requirePageUser();
  const { kind, id } = await params;
  const to = await askPageFor(getDb(), kind, decodeURIComponent(id));
  if (!to) notFound();
  redirect(to);
}
