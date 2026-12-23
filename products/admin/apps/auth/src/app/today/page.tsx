import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { getCurrentAdmin, getCurrentIdentity } from "@/lib/session";
import { dayPageFor } from "@/modules/today/service";

export const dynamic = "force-dynamic";

/** The menu's Today: the Home that draws a person's day where they have one, else this app with its side panel open. */
export default async function TodayPage() {
  const who = await getCurrentIdentity();
  if (!who) redirect("/signin?next=/today");
  redirect((await dayPageFor(db, who.identityId)) ?? ((await getCurrentAdmin()) ? "/?today=1" : "/profile?today=1"));
}
