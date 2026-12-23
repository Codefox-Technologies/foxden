import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import type { ViewList } from "@/modules/saved-views/query";
import { listSavedViews } from "@/modules/saved-views/service";
import { ViewTabs } from "./view-tabs";

export async function SavedViews({ list }: { list: ViewList }) {
  const user = await requireUser();
  return <ViewTabs list={list} views={await listSavedViews(db, user, list)} admin={user.role === "admin"} />;
}
